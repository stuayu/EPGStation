import { inject, injectable } from 'inversify';
import * as apid from '../../../../api';
import ChannelUtil from '../../../util/ChannelUtil';
import { clampUndefinedDuration, isDurationUndefined } from '../../../util/ProgramDuration';
import Channel from '../../../db/entities/Channel';
import Program from '../../../db/entities/Program';
import IBroadcastAffiliation from '../../channel/IBroadcastAffiliation';
import IBroadcastRegion from '../../channel/IBroadcastRegion';
import IChannelDB from '../../db/IChannelDB';
import IProgramDB, { ProgramWithOverlap } from '../../db/IProgramDB';
import IConfiguration from '../../IConfiguration';
import IScheduleApiModel from './IScheduleApiModel';
import IEitPresentStore from '../../service/stream/util/IEitPresentStore';
import { resolveEitBroadcastTime, resolveEitOnAirProgram, resolveFreshEitProgram } from './EitOnAirResolver';
import ProgramAudioTrackUtil from '../../../util/ProgramAudioTrackUtil';
import ProgramAudioUtil from '../../../util/ProgramAudioUtil';
import { IToruCountModel } from '../../torne/IToruCountModel';
import IGGuideModel from '../../gguide/IGGuideModel';
import BundledChannelLogo from '../channel/BundledChannelLogo';

@injectable()
export default class ScheduleApiModel implements IScheduleApiModel {
    private channelDB: IChannelDB;
    private programDB: IProgramDB;
    private broadcastRegion: IBroadcastRegion;
    private broadcastAffiliation: IBroadcastAffiliation;
    private configuration: IConfiguration;
    private eitPresentStore?: IEitPresentStore;
    private toruCountModel?: IToruCountModel;
    private gGuideModel?: IGGuideModel;

    constructor(
        @inject('IChannelDB') channelDB: IChannelDB,
        @inject('IProgramDB') programDB: IProgramDB,
        @inject('IBroadcastRegion') broadcastRegion: IBroadcastRegion,
        @inject('IBroadcastAffiliation') broadcastAffiliation: IBroadcastAffiliation,
        @inject('IConfiguration') configuration: IConfiguration,
        @inject('IEitPresentStore') eitPresentStore?: IEitPresentStore,
        @inject('IToruCountModel') toruCountModel?: IToruCountModel,
        @inject('IGGuideModel') gGuideModel?: IGGuideModel,
    ) {
        this.channelDB = channelDB;
        this.programDB = programDB;
        this.broadcastRegion = broadcastRegion;
        this.broadcastAffiliation = broadcastAffiliation;
        this.configuration = configuration;
        this.eitPresentStore = eitPresentStore;
        this.toruCountModel = toruCountModel;
        this.gGuideModel = gGuideModel;
    }

    /**
     * 指定した program id の番組データを取得
     * @param programId: apid.ProgramId
     * @param isHalfWidth: boolean 半角で取得するか
     * @return Promise<apid.Schedule | null>
     */
    public async getSchedule(
        programId: apid.ProgramId,
        isHalfWidth: boolean,
    ): Promise<apid.ScheduleProgramItem | null> {
        const program = await this.programDB.findId(programId);

        if (program === null) return null;

        const result = this.toScheduleProgramItem(program, isHalfWidth, true);
        if (program.source === 'gguide' && this.gGuideModel !== undefined) {
            result.gGuide = await this.gGuideModel.detail(program);
        }
        return result;
    }

    /**
     * 番組表データを取得
     * @param option: apid.ScheduldOption
     * @return Promise<apid.Schedule[]>
     */
    public async getSchedules(option: apid.ScheduleOption): Promise<apid.Schedule[]> {
        await this.broadcastAffiliation.updateCache();

        const types: apid.ChannelType[] = [];
        if (option.GR === true) {
            types.push('GR');
        }
        if (option.BS === true) {
            types.push('BS');
        }
        if (option.CS === true) {
            types.push('CS');
        }
        if (option.SKY === true) {
            types.push('SKY');
        }
        if (option.NW1 === true) {
            types.push('NW1');
        }
        if (option.NW2 === true) {
            types.push('NW2');
        }
        if (option.NW3 === true) {
            types.push('NW3');
        }
        if (option.NW4 === true) {
            types.push('NW4');
        }
        if (option.NW5 === true) {
            types.push('NW5');
        }
        if (option.NW6 === true) {
            types.push('NW6');
        }
        if (option.NW7 === true) {
            types.push('NW7');
        }
        if (option.NW8 === true) {
            types.push('NW8');
        }
        if (option.NW9 === true) {
            types.push('NW9');
        }
        if (option.NW10 === true) {
            types.push('NW10');
        }
        if (option.NW11 === true) {
            types.push('NW11');
        }
        if (option.NW12 === true) {
            types.push('NW12');
        }
        if (option.NW13 === true) {
            types.push('NW13');
        }
        if (option.NW14 === true) {
            types.push('NW14');
        }
        if (option.NW15 === true) {
            types.push('NW15');
        }
        if (option.NW16 === true) {
            types.push('NW16');
        }
        if (option.NW17 === true) {
            types.push('NW17');
        }
        if (option.NW18 === true) {
            types.push('NW18');
        }
        if (option.NW19 === true) {
            types.push('NW19');
        }
        if (option.NW20 === true) {
            types.push('NW20');
        }
        if (option.NW21 === true) {
            types.push('NW21');
        }
        if (option.NW22 === true) {
            types.push('NW22');
        }
        if (option.NW23 === true) {
            types.push('NW23');
        }
        if (option.NW24 === true) {
            types.push('NW24');
        }
        if (option.NW25 === true) {
            types.push('NW25');
        }
        if (option.NW26 === true) {
            types.push('NW26');
        }
        if (option.NW27 === true) {
            types.push('NW27');
        }
        if (option.NW28 === true) {
            types.push('NW28');
        }
        if (option.NW29 === true) {
            types.push('NW29');
        }
        if (option.NW30 === true) {
            types.push('NW30');
        }
        if (option.NW31 === true) {
            types.push('NW31');
        }
        if (option.NW32 === true) {
            types.push('NW32');
        }
        if (option.NW33 === true) {
            types.push('NW33');
        }
        if (option.NW34 === true) {
            types.push('NW34');
        }
        if (option.NW35 === true) {
            types.push('NW35');
        }
        if (option.NW36 === true) {
            types.push('NW36');
        }
        if (option.NW37 === true) {
            types.push('NW37');
        }
        if (option.NW38 === true) {
            types.push('NW38');
        }
        if (option.NW39 === true) {
            types.push('NW39');
        }
        if (option.NW40 === true) {
            types.push('NW40');
        }
        if (option.BS4K === true) {
            types.push('BS4K');
        }
        if (option.CS4K === true) {
            types.push('CS4K');
        }

        if (types.length === 0) {
            throw new Error('GetScheduleTypesError');
        }

        const channels = await this.channelDB.findChannleTypes(types, true);
        const programs = await this.programDB.findSchedule({
            startAt: option.startAt,
            endAt: option.endAt,
            isHalfWidth: option.isHalfWidth,
            types: types,
            isFree: option.isFree,
        });

        return this.createSchedule(channels, programs, option.isHalfWidth, !!option.needsRawExtended);
    }

    /**
     * Channel[] と Program[] から apid.Schedule[] を生成する
     * @param channels: Channel[]
     * @param programs: Program[]
     * @param isHalfWidth: boolean true 半角文字で返す, false: オリジナルのまま
     * @param needsRawExtended rawExtended を必要とするか
     * @param includeEmptyChannels 番組情報が 1 件も無い放送局も空の programs で含めるか
     * @return apid.Schedule[]
     */
    private createSchedule(
        channels: Channel[],
        programs: Program[],
        isHalfWidth: boolean,
        needsRawExtended: boolean,
        includeEmptyChannels: boolean = false,
    ): apid.Schedule[] {
        // channelId ごとに programs をまとめる
        const programsIndex: { [key: number]: apid.ScheduleProgramItem[] } = {};
        for (const program of programs) {
            if (typeof programsIndex[program.channelId] === 'undefined') {
                programsIndex[program.channelId] = [];
            }

            programsIndex[program.channelId].push(this.toScheduleProgramItem(program, isHalfWidth, needsRawExtended));
        }

        // 内容が親チャンネルと同じサブチャンネルを除外する
        const targetChannels =
            this.configuration.getConfig().isHideDuplicateSubChannel === false
                ? channels
                : this.excludeDuplicateSubChannels(channels, programsIndex);

        // 番組情報が無くても表示する放送局 (親サービスのみ)
        const emptyChannelIds =
            includeEmptyChannels === true ? this.getParentChannelIds(targetChannels) : new Set<apid.ChannelId>();

        // 結果を格納する
        const result: apid.Schedule[] = [];
        for (const channel of targetChannels) {
            if (typeof programsIndex[channel.id] === 'undefined') {
                // EPG が取れていない放送局でも、映像・音声サービスの親サービスだけは
                // 空の番組一覧で返す (視聴はできるため放映中の一覧から消したくない)
                if (emptyChannelIds.has(channel.id) === false) {
                    continue;
                }

                result.push({
                    channel: this.toScheduleChannleItem(channel, isHalfWidth),
                    programs: [],
                });
                continue;
            }

            result.push({
                channel: this.toScheduleChannleItem(channel, isHalfWidth),
                // 放送時間未定の番組は暫定の終了時刻を持つため、次の番組に食い込まないよう切り詰める
                programs: clampUndefinedDuration(programsIndex[channel.id]),
            });
        }

        return result;
    }

    /**
     * 番組情報が無くても表示してよい放送局の id を返す
     *
     * 全サービスを列挙して返すチューナーサーバでは未運用のサブチャンネルや
     * データ放送・ワンセグまで並んでしまうため、
     * 映像・音声サービスかつ同一 networkId で serviceId 最小のもの (親サービス) に限る。
     * @param channels: Channel[]
     * @return Set<apid.ChannelId>
     */
    private getParentChannelIds(channels: Channel[]): Set<apid.ChannelId> {
        const parents: { [networkId: number]: Channel } = {};
        for (const channel of channels) {
            if (channel.type === null || ChannelUtil.isMediaService(channel.type) === false) {
                continue;
            }

            const parent = parents[channel.networkId];
            if (typeof parent === 'undefined' || channel.serviceId < parent.serviceId) {
                parents[channel.networkId] = channel;
            }
        }

        return new Set(Object.values(parents).map(c => c.id));
    }

    /**
     * 親チャンネルと同一内容のサブチャンネルを除いた Channel[] を返す
     *
     * 未運用のサブチャンネルまで全サービスを返すチューナーサーバ (recisdb-proxy 等) では
     * 親と同じ EIT がサブサービスにも載るため、同じ番組の列が並んでしまう。
     * 同一 networkId 内で serviceId が最小のものを親とし、自身の番組がすべて
     * 親の同時刻・同名の番組に含まれるサブチャンネルだけを除外する
     * (サブチャンネルが別番組を放送している間は除外しない)
     * @param channels: Channel[]
     * @param programsIndex: channelId ごとの番組一覧
     * @return Channel[]
     */
    private excludeDuplicateSubChannels(
        channels: Channel[],
        programsIndex: { [key: number]: apid.ScheduleProgramItem[] },
    ): Channel[] {
        // networkId ごとの親チャンネル (serviceId 最小) を求める
        const parents: { [networkId: number]: Channel } = {};
        for (const channel of channels) {
            const parent = parents[channel.networkId];
            if (typeof parent === 'undefined' || channel.serviceId < parent.serviceId) {
                parents[channel.networkId] = channel;
            }
        }

        // 親チャンネルの番組の索引 (開始時刻 + 番組名)
        const parentProgramIndex: { [networkId: number]: Set<string> } = {};
        for (const networkId in parents) {
            const programs = programsIndex[parents[networkId].id];
            if (typeof programs === 'undefined') {
                continue;
            }

            parentProgramIndex[networkId] = new Set(programs.map(p => `${p.startAt}_${p.name}`));
        }

        return channels.filter(channel => {
            const parent = parents[channel.networkId];
            if (typeof parent === 'undefined' || parent.id === channel.id) {
                return true;
            }

            const parentPrograms = parentProgramIndex[channel.networkId];
            const programs = programsIndex[channel.id];
            if (typeof parentPrograms === 'undefined' || typeof programs === 'undefined' || programs.length === 0) {
                return true;
            }

            // 1 件でも親に無い番組があれば別内容として残す
            return programs.some(p => parentPrograms.has(`${p.startAt}_${p.name}`) === false);
        });
    }

    /**
     * チャンネル指定時の番組表データ取得
     * @param option: id.ChannelScheduleOption
     * @return Promise<apid.Schedule[]>
     */
    public async getChannelSchedule(option: apid.ChannelScheduleOption): Promise<apid.Schedule[]> {
        await this.broadcastAffiliation.updateCache();

        const channel = await this.channelDB.findId(option.channelId);
        if (channel === null) {
            throw new Error('ChannelIsNotFound');
        }

        const programs: Program[][] = [];
        let baseTime = option.startAt;
        for (let i = 0; i < option.days; i++) {
            const p = await this.programDB.findSchedule({
                startAt: baseTime,
                endAt: baseTime + 60 * 60 * 24 * 1000,
                isHalfWidth: option.isHalfWidth,
                channelId: option.channelId,
                isFree: option.isFree,
            });
            programs.push(p);
            baseTime += 60 * 60 * 24 * 1000;
        }

        const channelItem = this.toScheduleChannleItem(channel, option.isHalfWidth);
        const result: apid.Schedule[] = [];

        for (const program of programs) {
            result.push({
                channel: channelItem,
                // 番組表と同じく、放送時間未定の暫定終了時刻は次の番組の開始までにする
                programs: clampUndefinedDuration(
                    program.map(p => {
                        return this.toScheduleProgramItem(p, option.isHalfWidth, !!option.needsRawExtended);
                    }),
                ),
            });
        }

        return result;
    }

    /**
     * 放映中の番組情報を取得
     * @param option: apid.BroadcastingScheduleOption
     * @return Promise<apid.Schedule[]>
     */
    /**
     * 指定放送局で今放送中の番組から、ライブ配信で選べる音声トラック一覧を組み立てる
     *
     * ライブには実ファイルが無いため、録画済みのように ffprobe では調べられない。
     * 放送中番組の音声 ES 情報 (Mirakurun の Program.audios[]) から導出する。
     * 二か国語 (デュアルモノラル) でも複数音声 ES でもない場合は空配列を返す (切替 UI を出さない)
     * @param channelId: apid.ChannelId
     * @return Promise<apid.VideoAudioTrack[]>
     */
    public async getLiveAudioTracks(channelId: apid.ChannelId): Promise<apid.VideoAudioTrack[]> {
        return (await this.getLiveAudioTrackInfo(channelId)).tracks;
    }

    /** 音声の切り替え先がない場合と、番組情報がまだない場合を区別する。 */
    public async getLiveAudioTrackInfo(channelId: apid.ChannelId): Promise<apid.VideoAudioTracks> {
        // 放送波の EIT[p/f] を反映した「実際に流れている番組」を使いたいので放映中一覧を経由する
        const schedules = await this.getBroadcastingSchedule({ isHalfWidth: false });
        const program = schedules.find(schedule => schedule.channel.id === channelId)?.programs[0];
        if (typeof program === 'undefined') {
            return { tracks: [], known: false };
        }

        return {
            tracks: ProgramAudioTrackUtil.getLiveAudioTracks(program.audios, program.audioComponentType),
            known: (program.audios?.length ?? 0) > 0 || typeof program.audioComponentType === 'number',
        };
    }

    public async getBroadcastingSchedule(option: apid.BroadcastingScheduleOption): Promise<apid.Schedule[]> {
        await this.broadcastAffiliation.updateCache();

        const channels = await this.channelDB.findAll(true);
        const programs = await this.programDB.findBroadcasting(option);

        // 次の番組も返す場合は放送中 + 次の 2 件までに切り詰める
        const programLimit = option.includeNextProgram === true ? 2 : 1;

        // EPG が未取得の放送局も一覧に出す (視聴はできるため)
        const now = new Date().getTime() + (option.time ?? 0);
        return await Promise.all(
            this.createSchedule(channels, programs, option.isHalfWidth, true, true).map(async s => {
                // 未定番組は次番組の開始時刻までに切り詰めた終了時刻で放送中判定する。
                // Mirakurun の暫定3時間の endAt を使うと、前番組が現在番組に居座る
                s.programs = s.programs.filter(program => program.endAt > now);

                // 配信中の放送波から読んだ EIT[p/f] があれば、そちらを現在番組の正とする。
                // Mirakurun の EPG が古い・誤っていても、実際に流れている番組を先頭へ出す
                const channel = channels.find(c => c.id === s.channel.id);
                if (channel !== undefined) {
                    const eitProgram = resolveEitOnAirProgram(
                        programs.filter(p => p.channelId === channel.id),
                        channel,
                        this.eitPresentStore?.get(channel.id) ?? null,
                        now,
                    );
                    if (eitProgram !== null) {
                        const item = this.toScheduleProgramItem(eitProgram, option.isHalfWidth, true);
                        // 放送時刻も放送波を正とする。Mirakurun の EPG が終了時刻を確定値で持っていても、
                        // EIT が放送時間未定と言っているなら未定として返す (画面もその表示になる)
                        const eit = this.eitPresentStore?.get(channel.id) ?? null;
                        if (eit !== null) {
                            const time = resolveEitBroadcastTime(eit, item.startAt, Math.max(item.endAt, now));
                            item.startAt = time.startAt;
                            item.endAt = time.endAt;
                            item.isDurationUndefined = time.isDurationUndefined;
                        }
                        // 現在番組を EIT のものへ差し替え、後続 (次番組) はそのまま残す
                        // EIT が放送中と示す間は、開始時刻を過ぎた補完番組を次番組にしない
                        s.programs = [
                            item,
                            ...s.programs.filter(
                                program =>
                                    program.id !== item.id && !(program.source === 'gguide' && program.startAt <= now),
                            ),
                        ];
                    }
                    const following = this.eitPresentStore?.getFollowing(channel.id) ?? null;
                    let followingProgram = resolveFreshEitProgram(programs, channel, following, now);
                    if (followingProgram === null && following !== null) {
                        const followingId = channel.id * 100000 + following.eventId;
                        followingProgram = await this.programDB.findId(followingId);
                    }
                    if (followingProgram !== null && following !== null) {
                        const item = this.toScheduleProgramItem(followingProgram, option.isHalfWidth, true);
                        const time = resolveEitBroadcastTime(following, item.startAt, item.endAt);
                        item.startAt = time.startAt;
                        item.endAt = time.endAt;
                        item.isDurationUndefined = time.isDurationUndefined;
                        const currentItem = s.programs[0];
                        s.programs = currentItem
                            ? [
                                  currentItem,
                                  item,
                                  ...s.programs.filter(p => p.id !== item.id && p.id !== currentItem.id),
                              ]
                            : [item];
                    }
                }
                if (s.programs.length > programLimit) {
                    s.programs = s.programs.slice(0, programLimit);
                }

                return s;
            }),
        );
    }

    /**
     * 番組検索
     * @param option: RuleSearchOption
     * @param isHalfWidth: boolean true 半角文字で返す, false: オリジナルのまま
     * @param limit?: number 最大取得件数
     * @return Promise<ScheduleProgramItem[]>
     */
    public async search(
        option: apid.RuleSearchOption,
        isHalfWidth: boolean,
        limit?: number,
        toru?: Pick<
            apid.ScheduleSearchOption,
            'toruSort' | 'toruDisplayMode' | 'toruRegionId' | 'toruGroupId' | 'onAirOnly'
        >,
    ): Promise<apid.ScheduleProgramItem[]> {
        const programs = await this.programDB.findRule({
            searchOption: option,
            // popularity/count sorting must happen before page truncation.
            limit,
            skipLimit: toru?.toruSort !== undefined,
            // 放送中の判定は検索を実行した時刻で行う (保存された検索条件には時刻を持たせない)
            onAirAt: toru?.onAirOnly === true ? Date.now() : undefined,
        });

        if (toru?.toruSort !== undefined) {
            const snapshot = this.toruCountModel?.snapshot();
            const channelTypes =
                toru.toruGroupId === undefined
                    ? null
                    : new Map((await this.channelDB.findAll()).map(channel => [channel.id, channel.channelType]));
            const withCount = programs.flatMap(program => {
                const count = snapshot?.programCounts[String(program.id)];
                if (
                    count === undefined ||
                    (toru.toruRegionId !== undefined && !count.regions.includes(toru.toruRegionId))
                )
                    return [];
                if (toru.toruGroupId !== undefined) {
                    const type = channelTypes?.get(program.channelId);
                    const group =
                        type === 'GR' || (typeof type === 'string' && type.startsWith('NW'))
                            ? 1
                            : type === 'BS'
                              ? 2
                              : type === 'CS'
                                ? 5
                                : null;
                    if (group !== toru.toruGroupId) return [];
                }
                return [{ program, count }];
            });
            withCount.sort((a, b) => {
                const local = toru.toruDisplayMode === 'local';
                if (toru.toruSort === 'popularity') {
                    const ratioA =
                        (local
                            ? a.count.localRatio !== undefined
                                ? a.count.localRatio
                                : a.count.ratio
                            : a.count.ratio) ?? -1;
                    const ratioB =
                        (local
                            ? b.count.localRatio !== undefined
                                ? b.count.localRatio
                                : b.count.ratio
                            : b.count.ratio) ?? -1;
                    if (ratioA !== ratioB) return ratioB - ratioA;
                }
                const countA = local ? (a.count.localCount ?? a.count.count) : a.count.count;
                const countB = local ? (b.count.localCount ?? b.count.count) : b.count.count;
                if (countA !== countB) return countB - countA;
                if (a.program.startAt !== b.program.startAt) return a.program.startAt - b.program.startAt;
                return a.program.id - b.program.id;
            });
            const sorted = withCount.slice(0, limit).map(item => item.program);
            return sorted.map(program => this.toScheduleProgramItem(program, isHalfWidth, true));
        }

        return programs.map(p => {
            return this.toScheduleProgramItem(p, isHalfWidth, true);
        });
    }

    /**
     * Program を ScheduleProgramItem に変換する
     * @param program: Program | ProgramWithOverlap
     * @param isHalfWidth: boolean true 半角文字で返す, false: オリジナルのまま
     * @param needsRawExtended rawExtended を必要とするか
     * @return apid.ScheduleProgramItem
     */
    private toScheduleProgramItem(
        program: Program | ProgramWithOverlap,
        isHalfWidth: boolean,
        needsRawExtended: boolean,
    ): apid.ScheduleProgramItem {
        const result: apid.ScheduleProgramItem = {
            id: program.id,
            channelId: program.channelId,
            startAt: program.startAt,
            endAt: program.endAt,
            isFree: program.isFree,
            name: isHalfWidth ? program.halfWidthName : program.name,
            source: program.source,
        };

        // 放送時間未定の番組は endAt が暫定値であることをクライアントへ伝える
        if (isDurationUndefined(program.duration) === true) {
            result.isDurationUndefined = true;
        }

        if (program.description !== null) {
            if (isHalfWidth === true) {
                if (program.halfWidthDescription !== null) {
                    result.description = program.halfWidthDescription;
                }
            } else {
                result.description = program.description;
            }
        }

        if (program.extended !== null) {
            if (isHalfWidth === true) {
                if (program.halfWidthExtended !== null) {
                    result.extended = program.halfWidthExtended;
                }
            } else {
                result.extended = program.extended;
            }
        }

        if (needsRawExtended === true && program.rawExtended !== null) {
            if (isHalfWidth === true) {
                if (program.rawHalfWidthExtended !== null) {
                    result.rawExtended = JSON.parse(program.rawHalfWidthExtended);
                }
            } else {
                result.rawExtended = JSON.parse(program.rawExtended);
            }
        }

        if (program.genre1 !== null) {
            result.genre1 = program.genre1;
        }

        if (program.subGenre1 !== null) {
            result.subGenre1 = program.subGenre1;
        }

        if (program.genre2 !== null) {
            result.genre2 = program.genre2;
        }

        if (program.subGenre2 !== null) {
            result.subGenre2 = program.subGenre2;
        }

        if (program.genre3 !== null) {
            result.genre3 = program.genre3;
        }

        if (program.subGenre3 !== null) {
            result.subGenre3 = program.subGenre3;
        }

        if (program.videoType !== null) {
            result.videoType = <any>program.videoType;
        }

        if (program.videoResolution !== null) {
            result.videoResolution = <any>program.videoResolution;
        }

        if (program.videoStreamContent !== null) {
            result.videoStreamContent = program.videoStreamContent;
        }

        if (program.videoComponentType !== null) {
            result.videoComponentType = program.videoComponentType;
        }

        if (program.audioSamplingRate !== null) {
            result.audioSamplingRate = <any>program.audioSamplingRate;
        }

        if (program.audioComponentType !== null) {
            result.audioComponentType = program.audioComponentType;
        }

        const audios = ProgramAudioUtil.parse(program.audios);
        if (audios !== null) {
            result.audios = audios;
        }

        return result;
    }

    /**
     * Channel を ScheduleChannleItem に変換する
     * @param channel: Channel
     * @param isHalfWidth: boolean true 半角文字で返す, false: オリジナルのまま
     * @return ScheduleChannleItem
     */
    private toScheduleChannleItem(channel: Channel, isHalfWidth: boolean): apid.ScheduleChannleItem {
        const result: apid.ScheduleChannleItem = {
            id: channel.id,
            serviceId: channel.serviceId,
            networkId: channel.networkId,
            name: isHalfWidth ? channel.halfWidthName : channel.name,
            hasLogoData: channel.hasLogoData || BundledChannelLogo.has(channel),
            channelType: <any>channel.channelType,
            type: channel.type,
        };

        if (channel.remoteControlKeyId !== null) {
            result.remoteControlKeyId = channel.remoteControlKeyId;
        }

        // 地上波系は地域情報を付与する
        const region = this.broadcastRegion.getRegion({
            networkId: channel.networkId,
            serviceId: channel.serviceId,
            channelType: channel.channelType,
        });
        if (region !== null) {
            result.region = region;
        }

        // 地上波系は BIT から収集した系列情報を付与する (未受信の局は局名から同梱データで補う)
        const affiliation = this.broadcastAffiliation.getAffiliation({
            networkId: channel.networkId,
            channelType: channel.channelType,
            name: channel.halfWidthName ?? channel.name,
        });
        if (affiliation !== null) {
            result.affiliation = affiliation;
        }

        return result;
    }
}
