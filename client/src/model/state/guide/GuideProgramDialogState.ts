import { IGuideProgramDialogSettingStorageModel, NONE_ENCODE_OPTION } from '@/model/storage/guide/IGuideProgramDialogSettingStorageModel';
import { inject, injectable } from 'inversify';
import * as apid from '../../../../../api';
import { AudioComponentType, AudioSamplingRate, VideoComponentType } from '../../../lib/event';
import DateUtil from '../../../util/DateUtil';
import GenreUtil from '../../../util/GenreUtil';
import IChannelModel, { Channel } from '../../channels/IChannelModel';
import IReservesApiModel from '../../api/reserves/IReservesApiModel';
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
    private serverConfig: IServerConfigModel;
    private setting: IGuideProgramDialogSettingStorageModel;
    private channelModel: IChannelModel;
    private settingModel: ISettingStorageModel;
    private programId: apid.ProgramId | null = null;
    private program: apid.ScheduleProgramItem | null = null;

    constructor(
        @inject('IReservesApiModel') reservesApiModel: IReservesApiModel,
        @inject('IServerConfigModel') serverConfig: IServerConfigModel,
        @inject('IGuideProgramDialogSettingStorageModel') setting: IGuideProgramDialogSettingStorageModel,
        @inject('IChannelModel') channelModel: IChannelModel,
        @inject('ISettingStorageModel') settingModel: ISettingStorageModel,
    ) {
        this.reservesApiModel = reservesApiModel;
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
        this.alternatives = [...(option.alternatives ?? [])];
        this.applyProgram(option);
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
        const isHalfWidth = this.settingModel.getSavedValue().isHalfWidthDisplayed;
        return this.channelModel.findChannel(channelId, isHalfWidth);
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
