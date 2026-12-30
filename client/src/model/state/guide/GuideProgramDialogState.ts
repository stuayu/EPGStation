import { IGuideProgramDialogSettingStorageModel, NONE_ENCODE_OPTION } from '@/model/storage/guide/IGuideProgramDialogSettingStorageModel';
import { inject, injectable } from 'inversify';
import * as apid from '../../../../../api';
import { AudioComponentType, AudioSamplingRate, VideoComponentType } from '../../../lib/event';
import DateUtil from '../../../util/DateUtil';
import { toDialogReserve } from '../../../util/ToruDisplayUtil.mjs';
import GenreUtil from '../../../util/GenreUtil';
import IChannelModel, { Channel } from '../../channels/IChannelModel';
import IReservesApiModel from '../../api/reserves/IReservesApiModel';
import IScheduleApiModel from '../../api/schedule/IScheduleApiModel';
import IServerConfigModel from '../../serverConfig/IServerConfigModel';
import { ISettingStorageModel } from '../../storage/setting/ISettingStorageModel';
import IGuideProgramDialogState, {
    DisplayProgramData,
    ProgramDialogAlternative,
    ProgramDialogOpenOption,
    ProgramDialogReseveItem,
} from './IGuideProgramDialogState';

@injectable()
export default class GuideProgramDialogState implements IGuideProgramDialogState {
    public isOpen: boolean = false;
    public displayData: DisplayProgramData | null = null;
    public reserve: ProgramDialogReseveItem | null = null;
    public alternatives: ProgramDialogAlternative[] = [];

    private reservesApiModel: IReservesApiModel;
    private scheduleApiModel: IScheduleApiModel;
    private serverConfig: IServerConfigModel;
    private setting: IGuideProgramDialogSettingStorageModel;
    private channelModel: IChannelModel;
    private settingModel: ISettingStorageModel;
    private programId: apid.ProgramId | null = null;
    private program: apid.ScheduleProgramItem | null = null;
    /** 開くたびに増やす。候補の取得結果が、閉じた後・別の開き方の後に届いたものかを見分けるため */
    private openSeq: number = 0;

    constructor(
        @inject('IReservesApiModel') reservesApiModel: IReservesApiModel,
        @inject('IScheduleApiModel') scheduleApiModel: IScheduleApiModel,
        @inject('IServerConfigModel') serverConfig: IServerConfigModel,
        @inject('IGuideProgramDialogSettingStorageModel') setting: IGuideProgramDialogSettingStorageModel,
        @inject('IChannelModel') channelModel: IChannelModel,
        @inject('ISettingStorageModel') settingModel: ISettingStorageModel,
    ) {
        this.reservesApiModel = reservesApiModel;
        this.scheduleApiModel = scheduleApiModel;
        this.serverConfig = serverConfig;
        this.setting = setting;
        this.channelModel = channelModel;
        this.settingModel = settingModel;
    }

    /**
     * ダイアログを開く
     * @param option: ProgramDialogOpenOption
     */
    public open(option: ProgramDialogOpenOption): void {
        this.isOpen = true;
        this.openSeq++;
        this.alternatives = [...(option.alternatives ?? [])];
        this.applyProgram(option);
        // 候補が渡されないとき (番組表・検索・ホームなど) だけ、同時放送の候補を 1 回取りにいく。結果は待たずに表示する
        if (option.alternatives === undefined && option.program.source !== 'gguide')
            void this.loadAlternatives(option.program.id, this.openSeq);
    }

    /**
     * 同時放送の候補を取得し、2 局以上そろっていれば切り替えを出す。
     * 失敗・オフラインのときは既存の表示のまま (通知もしない)。
     * 届く前に閉じた、または別の番組を開いた・切り替えたときは結果を捨てる。
     * @param programId: apid.ProgramId 開いた番組
     * @param seq: number 開いたときの番号
     */
    private async loadAlternatives(programId: apid.ProgramId, seq: number): Promise<void> {
        let response: apid.ProgramAlternativesResponse;
        try {
            response = await this.scheduleApiModel.getProgramAlternatives(programId, this.isHalfWidth());
        } catch (_error) {
            return;
        }
        if (this.isOpen === false || seq !== this.openSeq || this.programId !== programId) return;
        if (response.items.length < 2) return;
        this.alternatives = response.items.map(item => {
            // toDialogReserve は JS の変換で、type は ReserveType の値だけを返す (ランキングの候補と同じ変換)
            const reserve = toDialogReserve(item.reservation) as ProgramDialogReseveItem | undefined;
            return {
                channel: this.findChannel(item.channelId),
                program: item.program,
                ...(reserve !== undefined ? { reserve } : {}),
                relation: item.relation,
                certainty: item.certainty,
                evidence: item.evidence,
            };
        });
        // 呼び出し元が予約状態を渡さなかったときは、候補の中の開いている番組の予約状態で補う (渡されていれば変えない)
        if (this.reserve === null) {
            const own = this.alternatives.find(item => item.program.id === programId);
            if (typeof own?.reserve !== 'undefined') this.reserve = own.reserve;
        }
    }

    /**
     * 開いたまま、候補の番組へ切り替える。候補に無い番組は無視する
     * @param alternative: ProgramDialogAlternative
     */
    public selectAlternative(alternative: ProgramDialogAlternative): void {
        if (this.isOpen === false) return;
        const target = this.alternatives.find(item => item.program.id === alternative.program.id);
        if (typeof target === 'undefined') return;
        this.applyProgram(target);
    }

    /**
     * 候補一覧を差し替える。表示中の番組の候補が入れ替わったときに使う (表示中の番組は変えない)
     * @param alternatives: ProgramDialogAlternative[]
     */
    public updateAlternatives(alternatives: ProgramDialogAlternative[]): void {
        this.alternatives = [...alternatives];
    }

    /**
     * 表示する番組・予約状態・番組 ID を入れ替える (open と局の切り替えで共通)
     */
    private applyProgram(option: ProgramDialogOpenOption | ProgramDialogAlternative): void {
        this.program = option.program;
        this.setProgramData(option);
        this.reserve = typeof option.reserve === 'undefined' ? null : option.reserve;
        this.programId = option.program.id;
    }

    /**
     * ダイアログを閉じる
     */
    public close(): void {
        this.isOpen = false;
        this.openSeq++;
        this.displayData = null;
        this.reserve = null;
        this.programId = null;
        this.alternatives = [];
    }

    /**
     * ダイアログに表示するデータをセットする
     */
    private setProgramData(dialogData: ProgramDialogOpenOption | ProgramDialogAlternative): void {
        const startAt = dialogData.program.startAt;
        const endAt = dialogData.program.endAt;
        const duration = Math.floor((endAt - startAt) / 1000 / 60);

        // 局が渡されない場合 (ランキング等) は局情報から引く。引けなければ従来どおり ID を出す
        const channel = dialogData.channel ?? this.findChannel(dialogData.program.channelId);
        const result: DisplayProgramData = {
            channelName: channel === null ? dialogData.program.channelId.toString(10) : channel.name,
            programName: dialogData.program.name,
            // 放送時間未定 (ARIB の duration = 0xFFFFFF) の番組は endAt が暫定値なので終了時刻を出さない
            time:
                (dialogData.program as { isDurationUndefined?: boolean }).isDurationUndefined === true
                    ? `${DateUtil.format(DateUtil.getJaDate(new Date(startAt)), 'MM/dd hh:mm ~ ')}(終了時刻未定)`
                    : DateUtil.format(DateUtil.getJaDate(new Date(startAt)), 'MM/dd hh:mm ~ ') +
                      DateUtil.format(DateUtil.getJaDate(new Date(endAt)), ' hh:mm') +
                      `(${duration.toString(10)}分)`,
            isFree: dialogData.program.isFree,
        };

        // ジャンル情報
        const genres: string[] = [];
        if (typeof dialogData.program.genre1 !== 'undefined') {
            const genre = this.convertGenreToStr(dialogData.program.genre1, dialogData.program.subGenre1);
            if (genre !== null) {
                genres.push(genre);
            }
        }
        if (typeof dialogData.program.genre2 !== 'undefined') {
            const genre = this.convertGenreToStr(dialogData.program.genre2, dialogData.program.subGenre2);
            if (genre !== null) {
                genres.push(genre);
            }
        }
        if (typeof dialogData.program.genre3 !== 'undefined') {
            const genre = this.convertGenreToStr(dialogData.program.genre3, dialogData.program.subGenre3);
            if (genre !== null) {
                genres.push(genre);
            }
        }
        if (genres.length > 0) {
            result.genres = genres;
        }

        // description
        if (typeof dialogData.program.description !== 'undefined') {
            result.description = dialogData.program.description;
        }

        // extended
        if (typeof dialogData.program.extended !== 'undefined') {
            result.extended = dialogData.program.extended;
        }

        // videoType
        if (typeof dialogData.program.videoComponentType !== 'undefined') {
            const videoType = this.getVideoType(dialogData.program.videoComponentType);
            if (videoType !== null) {
                result.videoType = videoType;
            }
        }

        // audioType
        if (typeof dialogData.program.audioComponentType !== 'undefined') {
            const audioType = this.getAudioMode(dialogData.program.audioComponentType);
            if (audioType !== null) {
                result.audioType = audioType;
            }
        }

        // audioSamplingRate
        if (typeof dialogData.program.audioSamplingRate !== 'undefined') {
            const audioSamplingRate = this.getAudioSamplingRate(dialogData.program.audioSamplingRate);
            if (audioSamplingRate !== null) {
                result.audioSamplingRate = audioSamplingRate;
            }
        }

        this.displayData = result;
    }

    /**
     * 局情報を引く
     * @param channelId: apid.ChannelId
     * @return Channel | null
     */
    private findChannel(channelId: apid.ChannelId): Channel | null {
        return this.channelModel.findChannel(channelId, this.isHalfWidth());
    }

    /**
     * 半角表示の設定を返す
     * @return boolean
     */
    private isHalfWidth(): boolean {
        return this.settingModel.getSavedValue().isHalfWidthDisplayed;
    }

    /**
     * ジャンル情報を文字列にして返す
     * @param genre: ProgramGenreLv1
     * @param subGenre: ProgramGenreLv2
     */
    private convertGenreToStr(genre: apid.ProgramGenreLv1, subGenre?: apid.ProgramGenreLv2): string | null {
        return GenreUtil.getGenres(genre, subGenre);
    }

    /**
     * video 情報を取得
     * @param videoComponentType: number
     * @return videoComponentType | null
     */
    private getVideoType(videoComponentType: number): string | null {
        const str = (VideoComponentType as any)[videoComponentType];

        return typeof str === 'undefined' ? null : str;
    }

    /**
     * 音声情報を取得
     * @param audioComponentType: number
     * @return audio type | null
     */
    private getAudioMode(audioComponentType: number): string | null {
        const str = (AudioComponentType as any)[audioComponentType];

        return typeof str === 'undefined' ? null : str;
    }

    /**
     * 音声サンプリングレートを返す
     * @return audio sampling rate | null
     */
    private getAudioSamplingRate(audioSamplingRate: apid.ProgramAudioSamplingRate): string | null {
        const str = AudioSamplingRate[audioSamplingRate];

        return typeof str === 'undefined' ? null : str;
    }

    /**
     * ダイアログで表示している番組の program id を返す
     * @return ProgramId | null
     */
    public getProgramId(): apid.ProgramId | null {
        return this.programId;
    }

    /**
     * program 情報を返す
     * @return apid.ScheduleProgramItem | null
     */
    public getProgram(): apid.ScheduleProgramItem | null {
        return this.program;
    }

    /**
     * エンコードリストを返す
     * @return string
     */
    public getEncodeList(): string[] {
        const config = this.serverConfig.getConfig();

        if (config === null) {
            return [];
        }

        const list: string[] = [NONE_ENCODE_OPTION];
        for (const e of config.encode) {
            list.push(e);
        }

        return list;
    }

    /**
     * ダイアログで表示している番組の予約情報を更新する
     * @param reserve: ProgramDialogReseveItem | null
     */
    public updateReserve(reserve: ProgramDialogReseveItem | null): void {
        this.reserve = reserve;
    }

    /**
     * 簡易予約追加
     */
    public async addReserve(): Promise<void> {
        if (this.programId === null) {
            throw new Error('ProgramIdIsNull');
        }

        const option: apid.ManualReserveOption = {
            programId: this.programId,
            allowEndLack: true,
        };

        if (this.setting.tmp.encode !== NONE_ENCODE_OPTION) {
            option.encodeOption = {
                mode1: this.setting.tmp.encode,
                isDeleteOriginalAfterEncode: this.setting.tmp.isDeleteOriginalAfterEncode,
            };
        }

        await this.reservesApiModel.add(option);
    }

    /**
     * 予約キャンセル
     */
    public async cancelReserve(): Promise<void> {
        if (this.reserve === null) {
            throw new Error('ReserveIsNull');
        }

        await this.reservesApiModel.cancel(this.reserve.reserveId);
    }

    /**
     * 予約除外状態の解除
     */
    public async removeReserveSkip(): Promise<void> {
        if (this.reserve === null) {
            throw new Error('ReserveIsNull');
        }

        await this.reservesApiModel.removeSkip(this.reserve.reserveId);
    }

    /**
     * 予約の重複状態を解除
     */
    public async removeReserveOverlap(): Promise<void> {
        if (this.reserve === null) {
            throw new Error('ReserveIsNull');
        }

        await this.reservesApiModel.removeOverlap(this.reserve.reserveId);
    }
}
