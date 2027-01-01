import { inject, injectable } from 'inversify';
import {
    And,
    FindOptionsWhere,
    In,
    IsNull,
    LessThan,
    LessThanOrEqual,
    Like,
    MoreThan,
    MoreThanOrEqual,
    ObjectLiteral,
} from 'typeorm';
import type { EntityManager, QueryDeepPartialEntity, QueryRunner } from 'typeorm';
import * as apid from '../../../api';
import * as mapid from '../../../node_modules/mirakurun/api';
import GGuideChannel from '../../db/entities/GGuideChannel';
import GGuideProgram from '../../db/entities/GGuideProgram';
import type { GuideBatch } from '../gguide/GGuideMerge';
import Program from '../../db/entities/Program';
import DateUtil from '../../util/DateUtil';
import { GUIDE_UNDEFINED_DURATION_HOLD_MS, isDurationUndefined, resolveEndAt } from '../../util/ProgramDuration';
import StrUtil from '../../util/StrUtil';
import IConfigFile from '../IConfigFile';
import IConfiguration from '../IConfiguration';
import ILogger from '../ILogger';
import ILoggerModel from '../ILoggerModel';
import IPromiseRetry from '../IPromiseRetry';
import DBUtil from './DBUtil';
import IChannelTypeIndex from './IChannelTypeHash';
import IDBOperator from './IDBOperator';
import IProgramDB, {
    FindRuleOption,
    FindScheduleIdOption,
    FindScheduleOption,
    ProgramUpdateValues,
    ProgramWithOverlap,
    ProgramKeepOption,
} from './IProgramDB';
import { EIT_FRESHNESS_MS, EitOnAirRecord, resolveEitBroadcastTime } from '../api/schedule/EitOnAirResolver';

interface FindQuery {
    strs: string[];
    param: ObjectLiteral;
}

interface KeywordOption {
    cs: boolean;
    regexp: boolean;
    name: boolean;
    description: boolean;
    extended: boolean;
}

const halfWidthByFullWidthKana = new Map<string, string>();
for (let code = 0xff66; code <= 0xff9d; code++) {
    const halfWidth = String.fromCharCode(code);
    halfWidthByFullWidthKana.set(halfWidth.normalize('NFKC'), halfWidth);
}
halfWidthByFullWidthKana.set('\u3099', '\uff9e');
halfWidthByFullWidthKana.set('\u309a', '\uff9f');

const toHalfWidthKana = (value: string): string => {
    return Array.from(value.normalize('NFKD'), char => halfWidthByFullWidthKana.get(char) ?? char).join('');
};

@injectable()
export default class ProgramDB implements IProgramDB {
    // 次の番組を探すときに放送中の番組から先読みする時間 (ms)
    private static readonly NEXT_PROGRAM_SEARCH_TIME = 4 * 60 * 60 * 1000;
    // program id をまとめて引くときの IN の分割単位
    private static readonly FIND_IDS_CHUNK_SIZE = 500;
    // Unicode 大文字小文字の候補展開が極端に大きくなった場合は SQL 候補条件を省略する
    private static readonly FUZZY_CANDIDATE_VARIANT_LIMIT = 256;

    private log: ILogger;
    private config: IConfigFile;
    private op: IDBOperator;
    private promieRetry: IPromiseRetry;

    constructor(
        @inject('ILoggerModel') logger: ILoggerModel,
        @inject('IConfiguration') conf: IConfiguration,
        @inject('IDBOperator') op: IDBOperator,
        @inject('IPromiseRetry') promieRetry: IPromiseRetry,
    ) {
        this.log = logger.getLogger();
        this.config = conf.getConfig();
        this.op = op;
        this.promieRetry = promieRetry;
    }

    /**
     * 全件削除 & 更新
     * @param channelTypes: IChannelTypeHash
     * @param programs: mapid.Program[]
     * @param deleteChannelIds: mapid.ServiceId[] 削除対象の
     */
    public async insert(
        channelTypes: IChannelTypeIndex,
        programs: mapid.Program[],
        deleteChannelIds: mapid.ServiceId[] = [],
        keepOption?: ProgramKeepOption,
        guide?: GuideBatch,
    ): Promise<void> {
        const updateTime = new Date().getTime();
        const values = this.createUniqueProgramValues(channelTypes, programs, updateTime);
        // EITの暫定延長ではなく実際の取得範囲を使う。
        const coverage = keepOption?.preserveUncovered === true ? this.snapshotCoverage(values) : null;
        await this.applyFreshEitOverrides(values);

        // get queryRunner
        const connection = await this.op.getConnection();
        const queryRunner = connection.createQueryRunner();

        // start transaction
        await queryRunner.startTransaction();

        let hasError = false;
        try {
            // 削除
            if (deleteChannelIds.length === 0) {
                if (typeof keepOption === 'undefined') {
                    await queryRunner.manager.createQueryBuilder().delete().from(Program).execute();
                } else if (coverage !== null && keepOption.replaceChannelIds !== undefined) {
                    await this.deleteCoveredSnapshotRows(queryRunner, values, coverage, keepOption);
                    // 範囲外として残した補完番組に EIT が重なる場合
                    if (this.config.gGuide?.enabled) {
                        await this.removeGuideConflicts(queryRunner.manager, values);
                    }
                } else {
                    // 過去の番組表データを残す設定の場合、保存期間内に終了した番組は削除しない
                    // (Mirakurun は終了した番組を返さないため、全件削除すると保存期間の指定が意味を持たなくなる)
                    const builder = queryRunner.manager
                        .createQueryBuilder()
                        .delete()
                        .from(Program)
                        .where('endAt >= :now', { now: keepOption.now });
                    if (keepOption.replaceChannelIds !== undefined) {
                        const conditions: string[] = [];
                        const parameters: Record<string, number[]> = {};
                        if (keepOption.replaceChannelIds.length > 0) {
                            conditions.push('channelId IN (:...replaceChannelIds)');
                            parameters.replaceChannelIds = keepOption.replaceChannelIds;
                        }
                        if ((keepOption.excludedServiceIds?.length ?? 0) > 0) {
                            conditions.push('serviceId IN (:...excludedServiceIds)');
                            parameters.excludedServiceIds = keepOption.excludedServiceIds!;
                        }
                        builder.andWhere(
                            conditions.length === 0 ? '1 = 0' : `(${conditions.join(' OR ')})`,
                            parameters,
                        );
                    }
                    if (keepOption.retentionThreshold !== null) {
                        builder.orWhere('endAt < :threshold', { threshold: keepOption.retentionThreshold });
                    }
                    await builder.execute();

                    // 残した過去番組と id が重複する分を削除する。
                    // Mirakurun は終了直後の番組もしばらく返し続けるため、保存期間内に終了した番組を
                    // 残したまま挿入すると主キーの重複 (ER_DUP_ENTRY) で全件更新が失敗する
                    await this.deleteKeptDuplicates(queryRunner, values, keepOption.now);
                    // 残した過去の補完番組に、遅れて届いた EIT が重なる場合
                    if (this.config.gGuide?.enabled) {
                        await this.removeGuideConflicts(queryRunner.manager, values);
                    }
                }
            } else {
                await queryRunner.manager.delete(Program, { channelId: In(deleteChannelIds) });
            }

            // 挿入処理
            for (const value of values) {
                await queryRunner.manager.insert(Program, value);
            }

            if (guide) {
                // 補完の失敗で EIT の更新まで巻き戻さないよう、SAVEPOINT 内で保存する
                try {
                    await queryRunner.manager.transaction(async manager => {
                        // 部分削除の経路では古い補完番組が残るため、今回の対象局の分を入れ替える
                        await manager.delete(Program, {
                            source: 'gguide',
                            endAt: MoreThan(updateTime),
                            ...(guide.channelIds.length > 0 ? { channelId: In(guide.channelIds) } : {}),
                        });
                        await this.insertGuide(manager, channelTypes, guide, updateTime, deleteChannelIds.length === 0);
                    });
                } catch (err: any) {
                    // MySQL のデッドロックは SAVEPOINT より外側も巻き戻すため、成功扱いにしない
                    if (err?.code === 'ER_LOCK_DEADLOCK') throw err;
                    this.log.system.warn(`G-GUIDE programs were not saved: ${err?.message}`);
                }
            }

            await queryRunner.commitTransaction();
        } catch (err: any) {
            this.log.system.error(err);
            hasError = true;
            // MySQL のデッドロック後は SAVEPOINT が消えていて rollback が失敗する (サーバ側は巻き戻し済み)
            await queryRunner.rollbackTransaction().catch(rollbackErr => this.log.system.error(rollbackErr));
        } finally {
            await queryRunner.release();
        }

        if (hasError) {
            throw new Error('InsertError');
        }
    }

    /**
     * 番組一覧を挿入する値へ変換し、同じ id は後に来たものだけを残す (update() と同じ後勝ち)。
     * Mirakurun の番組 id は transportStreamId を含まないため、同じ networkId を別の事業者が使うと
     * 重複し、そのまま挿入すると主キーの重複で全件更新全体が失敗する
     */
    private createUniqueProgramValues(
        channelTypes: IChannelTypeIndex,
        programs: mapid.Program[],
        updateTime: number,
    ): QueryDeepPartialEntity<Program>[] {
        const unique = new Map<number, { value: QueryDeepPartialEntity<Program>; program: mapid.Program }>();
        let duplicates = 0;
        const examples: string[] = [];

        for (const program of programs) {
            const value = this.createProgramValue(channelTypes, program, updateTime);
            if (value === null) continue;

            const id = Number(value.id);
            const previous = unique.get(id);
            if (previous !== undefined) {
                duplicates++;
                if (examples.length < 3) {
                    // transportStreamId は recisdb-proxy などが返すが mirakurun の型には無い
                    const tsid = (source: mapid.Program) =>
                        (source as mapid.Program & { transportStreamId?: number }).transportStreamId ?? '?';
                    examples.push(
                        `id=${id} networkId=${program.networkId} serviceId=${program.serviceId} ` +
                            `transportStreamId=${tsid(previous.program)}/${tsid(program)}`,
                    );
                }
            }
            unique.set(id, { value, program });
        }

        if (duplicates > 0) {
            this.log.system.warn(
                `EPG snapshot contains ${duplicates} duplicate program id(s); keeping the last of each (e.g. ${examples.join(', ')})`,
            );
        }

        return Array.from(unique.values(), entry => entry.value);
    }

    /** 定期取得時は補完番組だけを入れ替え、チューナーの再取得は行わない。 */
    public async replaceGuide(channelTypes: IChannelTypeIndex, guide: GuideBatch): Promise<void> {
        const connection = await this.op.getConnection();
        await connection.transaction(async manager => {
            const now = Date.now();
            await manager.delete(Program, { source: 'gguide', endAt: MoreThan(now) });
            await this.insertGuide(manager, channelTypes, guide, now, true);
        });
    }

    private async insertGuide(
        manager: EntityManager,
        index: IChannelTypeIndex,
        guide: GuideBatch,
        now: number,
        replaceChannels: boolean,
    ): Promise<void> {
        if (replaceChannels) {
            await manager.createQueryBuilder().delete().from(GGuideChannel).execute();
            for (let i = 0; i < guide.channels.length; i += 50) {
                await manager.insert(GGuideChannel, guide.channels.slice(i, i + 50));
            }
        }
        const programs = guide.programs.filter(({ program }) => program.startAt + program.duration > now);
        if (programs.length === 0) return;

        let earliest = Infinity;
        let latest = -Infinity;
        for (const { program } of programs) {
            earliest = Math.min(earliest, program.startAt);
            latest = Math.max(latest, program.startAt + program.duration);
        }
        // 終了扱いで残っている同じ枠は、延長された内容で入れ直す
        await this.deleteGuide(
            manager,
            programs.map(({ program }) => program.id),
        );
        const overlapsEit = this.createOverlapChecker(
            await manager.find(Program, {
                select: { channelId: true, startAt: true, endAt: true, duration: true },
                where: { source: IsNull(), startAt: LessThan(latest), endAt: MoreThan(earliest) },
            }),
        );

        const values: QueryDeepPartialEntity<Program>[] = [];
        const mappings: QueryDeepPartialEntity<GGuideProgram>[] = [];
        for (const { program, mapping } of programs) {
            if (overlapsEit(mapping.channelId, program.startAt, program.startAt + program.duration)) continue;
            const value = this.createProgramValue(index, program, now);
            if (!value) continue;
            values.push({ ...value, source: 'gguide' });
            mappings.push(mapping);
        }
        // SQLite のバインド変数の上限に収め、局数に比例する DB 往復を抑える。
        for (let i = 0; i < values.length; i += 20) {
            await manager.insert(Program, values.slice(i, i + 20));
            await manager.insert(GGuideProgram, mappings.slice(i, i + 20));
        }
    }

    private snapshotCoverage(values: QueryDeepPartialEntity<Program>[]): Map<number, Array<[number, number]>> {
        const ranges = new Map<number, Array<[number, number]>>();
        for (const value of values) {
            const { channelId, startAt, endAt, duration } = value;
            if (
                typeof channelId !== 'number' ||
                typeof startAt !== 'number' ||
                typeof endAt !== 'number' ||
                typeof duration !== 'number' ||
                duration <= 1 ||
                !Number.isSafeInteger(startAt) ||
                !Number.isSafeInteger(endAt) ||
                endAt <= startAt
            )
                continue;
            const list = ranges.get(channelId) ?? [];
            list.push([startAt, endAt]);
            ranges.set(channelId, list);
        }
        for (const [channelId, list] of ranges) {
            list.sort((a, b) => a[0] - b[0]);
            const merged: Array<[number, number]> = [];
            for (const range of list) {
                const last = merged.at(-1);
                if (last !== undefined && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]);
                else merged.push([...range]);
            }
            ranges.set(channelId, merged);
        }
        return ranges;
    }

    private async deleteCoveredSnapshotRows(
        runner: QueryRunner,
        values: QueryDeepPartialEntity<Program>[],
        coverage: Map<number, Array<[number, number]>>,
        options: ProgramKeepOption,
    ): Promise<void> {
        const manager = runner.manager;
        const chunkSize = ProgramDB.FIND_IDS_CHUNK_SIZE;
        if (values.some(value => typeof value.id !== 'number' || !Number.isSafeInteger(value.id) || value.id <= 0))
            throw new Error('InvalidSnapshotProgramId');
        const ids = new Set<number>(values.map(value => Number(value.id)));
        // 取得済みIDの置換と期限切れ・明示除外だけは従来通り。未知の局・時間帯を消さない。
        const oldIds = [...ids];
        for (let i = 0; i < oldIds.length; i += chunkSize)
            await manager.delete(Program, { id: In(oldIds.slice(i, i + chunkSize)) });
        if (options.retentionThreshold !== null)
            await manager.delete(Program, { endAt: LessThan(options.retentionThreshold) });
        for (const [column, excluded] of [
            ['channelId', options.excludedChannelIds ?? []],
            ['serviceId', options.excludedServiceIds ?? []],
        ] as const) {
            for (let i = 0; i < excluded.length; i += chunkSize)
                await manager
                    .createQueryBuilder()
                    .delete()
                    .from(Program)
                    .where(`${column} IN (:...ids)`, { ids: excluded.slice(i, i + chunkSize) })
                    .andWhere('endAt >= :now', { now: options.now })
                    .execute();
        }
        const channels = [...new Set(options.replaceChannelIds)].filter(id => coverage.has(id));
        for (let i = 0; i < channels.length; i += chunkSize) {
            const rows = await manager.find(Program, {
                where: { channelId: In(channels.slice(i, i + chunkSize)), endAt: MoreThanOrEqual(options.now) },
                select: { id: true, channelId: true, startAt: true, endAt: true, eitReceivedAt: true },
            });
            const covered: number[] = [];
            for (const row of rows) {
                // 直近の放送波による訂正は、別イベントの推測で消さない。
                if (row.eitReceivedAt !== null && options.now - Number(row.eitReceivedAt) <= EIT_FRESHNESS_MS) continue;
                const startAt = Number(row.startAt),
                    endAt = Number(row.endAt);
                if (
                    coverage
                        .get(Number(row.channelId))
                        ?.some(([start, end]) => startAt >= start && endAt <= end && endAt > startAt)
                )
                    covered.push(Number(row.id));
            }
            for (let j = 0; j < covered.length; j += chunkSize)
                await manager.delete(Program, { id: In(covered.slice(j, j + chunkSize)) });
        }
    }

    /**
     * 全件更新時に削除しなかった過去の番組のうち、これから挿入する番組と id が重複するものを削除する
     * @param queryRunner: QueryRunner 削除に使う queryRunner (呼び出し元のトランザクションを引き継ぐ)
     * @param values: QueryDeepPartialEntity<Program>[] これから挿入する番組
     * @param now: number 全件更新の基準時刻
     */
    private async deleteKeptDuplicates(
        queryRunner: QueryRunner,
        values: QueryDeepPartialEntity<Program>[],
        now: number,
    ): Promise<void> {
        // 残っているのは終了済みの番組だけなので、終了済みの番組の id だけを見れば良い
        const ids = values
            .filter(value => typeof value.endAt === 'number' && (value.endAt as number) < now)
            .map(value => value.id as apid.ProgramId);

        for (let i = 0; i < ids.length; i += ProgramDB.FIND_IDS_CHUNK_SIZE) {
            const chunk = ids.slice(i, i + ProgramDB.FIND_IDS_CHUNK_SIZE);
            await queryRunner.manager.delete(Program, { id: In(chunk) });
        }
    }

    /**
     * mapid.Program から QueryDeepPartialEntity<Program> を生成する
     * @param channelTypes: IChannelTypeHash,
     * @param program: mapid.Program,
     * @param updateTime: number 更新時間
     * @return QueryDeepPartialEntity<Program> | null データが作成出来ないときは null を返す
     */
    private createProgramValue(
        channelTypes: IChannelTypeIndex,
        program: mapid.Program,
        updateTime: number,
    ): QueryDeepPartialEntity<Program> | null {
        // 互換実装 (recisdb-proxy 等) は値が無い項目を undefined ではなく null で返すことがある
        if (typeof program.name === 'undefined' || program.name === null) {
            return null;
        }

        // channelType, channel
        if (
            typeof channelTypes[program.networkId] === 'undefined' ||
            typeof channelTypes[program.networkId][program.serviceId] === 'undefined'
        ) {
            // サービスが存在しない
            return null;
        }
        const channelId = channelTypes[program.networkId][program.serviceId].id;
        const channelType = channelTypes[program.networkId][program.serviceId].type;
        const channel = channelTypes[program.networkId][program.serviceId].channel;

        // genre
        let genre1: number | null = null;
        let subGenre1: number | null = null;
        let genre2: number | null = null;
        let subGenre2: number | null = null;
        let genre3: number | null = null;
        let subGenre3: number | null = null;
        if (typeof program.genres !== 'undefined' && program.genres !== null && program.genres.length > 0) {
            // 最大3つのジャンルを格納する
            if (program.genres[0].lv1 < 0xe) {
                genre1 = program.genres[0].lv1;
                subGenre1 = typeof program.genres[0].lv2 === 'undefined' ? null : program.genres[0].lv2;
            }

            if (program.genres.length > 1 && program.genres[1].lv1 < 0xe) {
                genre2 = program.genres[1].lv1;
                subGenre2 = typeof program.genres[1].lv2 === 'undefined' ? null : program.genres[1].lv2;
            }

            if (program.genres.length > 2 && program.genres[2].lv1 < 0xe) {
                genre3 = program.genres[2].lv1;
                subGenre3 = typeof program.genres[2].lv2 === 'undefined' ? null : program.genres[2].lv2;
            }
        }

        // 日本時間取得
        const jaDate = DateUtil.getJaDate(new Date(program.startAt));

        // 番組名
        const name =
            this.config.needToReplaceEnclosingCharacters === true
                ? StrUtil.toDBStr(StrUtil.replaceEnclosedCharacters(program.name))
                : StrUtil.toDBStr(program.name);
        const halfWidthName = StrUtil.toHalf(name);

        const value: QueryDeepPartialEntity<Program> = {
            id: program.id,
            updateTime: updateTime,
            channelId: channelId,
            eventId: program.eventId,
            serviceId: program.serviceId,
            networkId: program.networkId,
            startAt: program.startAt,
            // 放送時間未定 (duration が 1) の番組は暫定の終了時刻を入れる。
            // そのまま startAt + 1 にすると放送開始直後に「終了済み」となり一覧から消えるため
            endAt: resolveEndAt(program.startAt, program.duration),
            startHour: jaDate.getHours(),
            week: jaDate.getDay(),
            duration: program.duration,
            isFree: program.isFree,
            name: name,
            halfWidthName: halfWidthName,
            shortName: StrUtil.deleteBrackets(halfWidthName),
            genre1: genre1,
            subGenre1: subGenre1,
            genre2: genre2,
            subGenre2: subGenre2,
            genre3: genre3,
            subGenre3: subGenre3,
            channelType: channelType,
            channel: channel,
        };

        // description
        if (
            typeof program.description === 'undefined' ||
            program.description === null ||
            program.description.length === 0
        ) {
            value.description = null;
            value.halfWidthDescription = null;
        } else {
            const description =
                this.config.needToReplaceEnclosingCharacters === true
                    ? StrUtil.toDBStr(StrUtil.replaceEnclosedCharacters(program.description))
                    : StrUtil.toDBStr(program.description);
            value.description = description;
            value.halfWidthDescription = StrUtil.toHalf(description);
        }

        // extended
        if (typeof program.extended === 'undefined' || program.extended === null) {
            value.extended = null;
            value.halfWidthExtended = null;
            value.rawExtended = null;
            value.rawHalfWidthExtended = null;
        } else {
            const extended = this.createExtendedStr(program.extended);
            value.extended = extended;
            value.halfWidthExtended = StrUtil.toHalf(extended);

            value.rawExtended = JSON.stringify(program.extended);
            const halfRawExtended: { [key: string]: string } = {};
            for (const key in program.extended) {
                halfRawExtended[StrUtil.toHalf(key)] = StrUtil.toHalf(program.extended[key]);
            }
            value.rawHalfWidthExtended = JSON.stringify(halfRawExtended);
        }

        // video
        if (typeof program.video !== 'undefined' && program.video !== null) {
            value.videoType = program.video.type;
            value.videoResolution = program.video.resolution;
            value.videoStreamContent = program.video.streamContent;
            value.videoComponentType = program.video.componentType;
        }

        // audio
        if (typeof (program as any).audio !== 'undefined' && (program as any).audio !== null) {
            value.audioSamplingRate = (program as any).audio.samplingRate;
            value.audioComponentType = (program as any).audio.componentType;
        }

        // audios
        const audios = (program as any).audios;
        if (typeof audios !== 'undefined' && audios !== null && Array.isArray(audios) === true) {
            for (const audio of audios) {
                // audioSamplingRate / audioComponentType は互換用に main の値だけを格納する
                if (audio.isMain === false) {
                    continue;
                }

                value.audioSamplingRate = audio.samplingRate;
                value.audioComponentType = audio.componentType;
            }

            // 二か国語 (デュアルモノラル) や複数音声 ES の判別のため audios[] 全体も保持する
            if (audios.length > 0) {
                value.audios = JSON.stringify(
                    audios.map((audio: any) => {
                        return {
                            componentType: audio.componentType,
                            componentTag: audio.componentTag,
                            isMain: audio.isMain,
                            samplingRate: audio.samplingRate,
                            langs: audio.langs,
                        };
                    }),
                );
            }
        }

        return value;
    }

    /**
     * extended を結合
     * @param extended extended
     * @return string
     */
    private createExtendedStr(extended: { [description: string]: string }): string {
        let str = '';
        for (const key in extended) {
            if (key.slice(0, 1) === '◇') {
                str += `\n${key}\n${extended[key]}`;
            } else {
                str += `\n◇${key}\n${extended[key]}`;
            }
        }

        const ret = StrUtil.toDBStr(str).trim();

        return this.config.needToReplaceEnclosingCharacters === true ? StrUtil.replaceEnclosedCharacters(ret) : ret;
    }

    /**
     * event stream 用更新
     * @param channelTypes: IChannelTypeHash
     * @param values ProgramUpdateValues
     * @return Promise<void>
     */
    public async update(channelTypes: IChannelTypeIndex, values: ProgramUpdateValues): Promise<void> {
        const updateTime = new Date().getTime();
        const insertValues: QueryDeepPartialEntity<Program>[] = [];

        for (const program of values.insert) {
            const value = this.createProgramValue(channelTypes, program, updateTime);

            if (value !== null) {
                insertValues.push(value);
            }
        }

        for (const program of values.update) {
            const value = this.createProgramValue(channelTypes, program, updateTime);

            if (value !== null) {
                insertValues.push(value);
            }
        }
        await this.applyFreshEitOverrides(insertValues);

        // get queryRunner
        const connection = await this.op.getConnection();
        const queryRunner = connection.createQueryRunner();

        // start transaction
        await queryRunner.startTransaction();

        let hasError = false;
        try {
            // 失敗を握り潰して部分commitしない。PostgreSQLでも制約違反後のtransactionを継続しない。
            for (const id of values.delete) await queryRunner.manager.delete(Program, id);
            const ids = [...new Set(insertValues.map(value => Number(value.id)))];
            const existing = new Set<number>();
            for (let i = 0; i < ids.length; i += ProgramDB.FIND_IDS_CHUNK_SIZE) {
                const rows = await queryRunner.manager.find(Program, {
                    where: { id: In(ids.slice(i, i + ProgramDB.FIND_IDS_CHUNK_SIZE)) },
                    select: { id: true },
                });
                for (const row of rows) existing.add(Number(row.id));
            }

            // 挿入処理
            if (this.config.gGuide?.enabled) {
                await this.removeGuideConflicts(queryRunner.manager, insertValues);
            }
            for (const value of insertValues) {
                const id = Number(value.id);
                if (existing.has(id)) await queryRunner.manager.update(Program, id, value);
                else {
                    await queryRunner.manager.insert(Program, value);
                    existing.add(id);
                }
            }

            await queryRunner.commitTransaction();
        } catch (err: any) {
            this.log.system.error(err);
            hasError = true;
            await queryRunner.rollbackTransaction();
        } finally {
            await queryRunner.release();
        }

        if (hasError) {
            throw new Error('UpdateError');
        }
    }

    /** 保存する EIT と放送時間が重なる補完番組を削除する。 */
    private async removeGuideConflicts(
        manager: EntityManager,
        values: QueryDeepPartialEntity<Program>[],
    ): Promise<void> {
        if (values.length === 0) return;
        const rows = values.map(v => ({
            channelId: Number(v.channelId),
            startAt: Number(v.startAt),
            endAt: Number(v.endAt),
            duration: Number(v.duration),
        }));
        let earliest = Infinity;
        let latest = -Infinity;
        for (const row of rows) {
            earliest = Math.min(earliest, row.startAt);
            latest = Math.max(latest, row.endAt);
        }
        const guides = await manager.find(Program, {
            select: { id: true, channelId: true, startAt: true, endAt: true },
            where: { source: 'gguide', startAt: LessThan(latest), endAt: MoreThan(earliest) },
        });
        if (guides.length === 0) return;
        const overlapsEit = this.createOverlapChecker(rows);
        await this.deleteGuide(
            manager,
            guides.filter(row => overlapsEit(Number(row.channelId), row.startAt, row.endAt)).map(row => row.id),
        );
    }

    private async deleteGuide(manager: EntityManager, ids: apid.ProgramId[]): Promise<void> {
        for (let i = 0; i < ids.length; i += ProgramDB.FIND_IDS_CHUNK_SIZE) {
            await manager.delete(Program, {
                source: 'gguide',
                id: In(ids.slice(i, i + ProgramDB.FIND_IDS_CHUNK_SIZE)),
            });
        }
    }

    /**
     * 同じ放送局で放送時間が重なる EIT があるかを判定する関数を作る。
     * 放送時間未定の EIT は開始から GUIDE_UNDEFINED_DURATION_HOLD_MS だけを放送時間とみなす
     */
    private createOverlapChecker(
        rows: Pick<Program, 'channelId' | 'startAt' | 'endAt' | 'duration'>[],
    ): (channelId: number, startAt: number, endAt: number) => boolean {
        const byChannel = new Map<number, typeof rows>();
        for (const row of rows) {
            const channelId = Number(row.channelId);
            const list = byChannel.get(channelId);
            if (list) list.push(row);
            else byChannel.set(channelId, [row]);
        }

        return (channelId, startAt, endAt) =>
            byChannel.get(channelId)?.some(row => {
                const rowStartAt = Number(row.startAt);
                const rowEndAt = isDurationUndefined(row.duration)
                    ? Math.min(Number(row.endAt), rowStartAt + GUIDE_UNDEFINED_DURATION_HOLD_MS)
                    : Number(row.endAt);
                return rowStartAt < endAt && rowEndAt > startAt;
            }) === true;
    }

    /** 放送波 EIT[p/f] の時刻を番組へ保存し、Mirakurun 更新から保護する */
    public async applyEitProgram(channelId: apid.ChannelId, event: EitOnAirRecord): Promise<Program | null> {
        const connection = await this.op.getConnection();
        const repository = connection.getRepository(Program);
        const id = channelId * 100000 + event.eventId;
        const current = await repository.findOne({ where: { id } });
        if (current === null || typeof current === 'undefined') return null;

        const time = resolveEitBroadcastTime(event, current.startAt, current.endAt);
        const duration = event.durationSec === null ? current.duration : event.durationSec * 1000;
        const hasTimeChanged =
            current.startAt !== time.startAt || current.endAt !== time.endAt || current.duration !== duration;
        const updateTime = hasTimeChanged ? Math.max(new Date().getTime(), current.updateTime + 1) : current.updateTime;
        const patch = {
            startAt: time.startAt,
            endAt: time.endAt,
            duration,
            eitReceivedAt: event.receivedAt,
            eitStartAt: time.startAt,
            eitEndAt: time.endAt,
            eitDurationUndefined: time.isDurationUndefined,
            ...(hasTimeChanged ? { updateTime } : {}),
        };
        if (this.config.gGuide?.enabled && hasTimeChanged) {
            await connection.transaction(async manager => {
                await manager.update(Program, id, patch);
                await this.removeGuideConflicts(manager, [
                    { channelId, startAt: time.startAt, endAt: time.endAt, duration },
                ]);
            });
        } else {
            await repository.update(id, patch);
        }
        Object.assign(current, {
            startAt: time.startAt,
            endAt: time.endAt,
            duration,
            updateTime,
        });
        return current;
    }

    /** Mirakurun の値を、鮮度内の EIT 確定値で上書きする */
    private async applyFreshEitOverrides(values: QueryDeepPartialEntity<Program>[]): Promise<void> {
        if (values.length === 0) return;
        const connection = await this.op.getConnection();
        // DB 操作を queryRunner だけスタブする既存 UT では追加の照会を省く
        if (typeof (connection as any).getRepository !== 'function') return;
        const repository = connection.getRepository(Program);
        const now = new Date().getTime();
        for (const value of values) {
            if (typeof value.id !== 'number') continue;
            const current = await repository.findOne({ where: { id: value.id } });
            if (current === null || typeof current === 'undefined') continue;
            if (current.eitReceivedAt !== null && now - current.eitReceivedAt <= EIT_FRESHNESS_MS) {
                value.startAt = current.eitStartAt ?? current.startAt;
                value.endAt = current.eitEndAt ?? current.endAt;
                value.duration = current.eitDurationUndefined
                    ? current.duration
                    : Math.max(
                          0,
                          Math.round((current.eitEndAt ?? current.endAt) - (current.eitStartAt ?? current.startAt)),
                      );
                value.eitReceivedAt = current.eitReceivedAt;
                value.eitStartAt = current.eitStartAt;
                value.eitEndAt = current.eitEndAt;
                value.eitDurationUndefined = current.eitDurationUndefined;
            } else {
                // 鮮度切れ後は Mirakurun を正とする
                value.eitReceivedAt = null;
                value.eitStartAt = null;
                value.eitEndAt = null;
                value.eitDurationUndefined = false;
            }
        }
    }

    /**
     * 指定した時刻より古い番組情報を削除する
     * @param time: apid.UnixtimeMS
     * @return Promise<void>
     */
    public async deleteOld(time: apid.UnixtimeMS): Promise<void> {
        const connection = await this.op.getConnection();
        const repository = connection.getRepository(Program);

        await this.promieRetry.run(() => {
            return repository.delete({
                endAt: LessThan(time),
            });
        });
    }

    /**
     * program id を指定して検索
     * @param programId: program id
     * @return Promise<Program | null>
     */
    public async findId(programId: apid.ProgramId): Promise<Program | null> {
        const connection = await this.op.getConnection();

        const repository = connection.getRepository(Program);
        const result = await this.promieRetry.run(() => {
            return repository.findOne({
                where: [{ id: programId }],
            });
        });

        return typeof result === 'undefined' ? null : result;
    }

    /**
     * program id をまとめて指定して検索する
     * @param programIds: program id
     * @return Promise<Program[]> 見つかったものだけを返す
     */
    public async findIds(programIds: apid.ProgramId[]): Promise<Program[]> {
        if (programIds.length === 0) {
            return [];
        }

        const connection = await this.op.getConnection();
        const repository = connection.getRepository(Program);

        // SQL の IN が長くなりすぎないよう分割して引く
        const results: Program[] = [];
        for (let i = 0; i < programIds.length; i += ProgramDB.FIND_IDS_CHUNK_SIZE) {
            const chunk = programIds.slice(i, i + ProgramDB.FIND_IDS_CHUNK_SIZE);
            const programs = await this.promieRetry.run(() => {
                return repository.find({
                    where: { id: In(chunk) },
                });
            });
            results.push(...programs);
        }

        return results;
    }

    /**
     * networkId, serviceId, eventId を指定して検索
     * @param networkId: network id
     * @param serviceId: service id
     * @param eventId: event id
     * @return Promise<Program | null>
     */
    public async findEventRelayProgram(
        networkId: apid.NetworkId,
        serviceId: apid.ServiceId,
        eventId: apid.EventId,
    ): Promise<Program | null> {
        const connection = await this.op.getConnection();

        const repository = connection.getRepository(Program);
        const result = await this.promieRetry.run(() => {
            return repository.findOne({
                where: [
                    {
                        networkId: networkId,
                        serviceId: serviceId,
                        eventId: eventId,
                    },
                ],
            });
        });

        return typeof result === 'undefined' ? null : result;
    }

    /**
     * ルールにマッチする番組を検索
     * @param searchOption: apid.RuleSearchOption
     * @param reserveOption?: apid.RuleReserveOption
     * @return Promise<Program[]>
     */
    public async findRule(option: FindRuleOption): Promise<ProgramWithOverlap[]> {
        const connection = await this.op.getConnection();

        const query: FindQuery = {
            strs: [],
            param: {},
        };

        // set query
        this.setKeywordQuery(option.searchOption, query);
        this.setFuzzyCandidateQuery(option.searchOption, query);
        this.setChannelQuery(option.searchOption, query);
        this.setGenresQuery(option.searchOption, query);
        const hasMinuteTimes =
            option.searchOption.times?.some(
                time => typeof time.startMinute !== 'undefined' || typeof time.rangeMinute !== 'undefined',
            ) === true;
        if (hasMinuteTimes) this.setMinuteTimesQuery(option.searchOption, query, connection.options.type);
        if (!hasMinuteTimes) {
            this.setTimesQuery(option.searchOption, query);
        }
        this.setFreeQuery(option.searchOption, query);
        this.setDurationMinQuery(option.searchOption, query);
        this.setDurationMaxQuery(option.searchOption, query);
        this.setSearchPeriodsQuery(option.searchOption, query);
        if (typeof option.onAirAt !== 'undefined') this.setOnAirQuery(option.onAirAt, query);

        // joint query str
        let str = '';
        for (let i = 0; i < query.strs.length; i++) {
            if (query.strs[i].length === 0) {
                continue;
            }
            str += `(${query.strs[i]})`;
            if (i < query.strs.length - 1) {
                str += ' and ';
            }
        }

        // fuzzy キーワードと分指定時刻は結果行を取得してから評価するため、
        // SQL 条件がそれらだけなら候補取得用の真条件を置く。
        if (
            str.length === 0 &&
            ((option.searchOption.isFuzzy === true &&
                (typeof option.searchOption.keyword !== 'undefined' ||
                    typeof option.searchOption.ignoreKeyword !== 'undefined')) ||
                hasMinuteTimes)
        ) {
            str = '1 = 1';
        }

        // ルールのオプションが何もない場合
        if (str.length === 0) {
            throw new Error('InvalidFindRuleOption');
        }

        let select = await connection.createQueryBuilder().select('program');
        if (typeof option.reserveOption !== 'undefined' && option.reserveOption.avoidDuplicate === true) {
            select = select.addSelect(
                this.createOverlapQueryStr(option.reserveOption.periodToAvoidDuplicate),
                'overlap',
            );
        }
        const queryBuilder = select
            .from(Program, 'program')
            .where(str, query.param)
            // `+ 0` は startAt / endAt の索引を使わせないためのもの。条件が本文の部分一致だと、索引を順に辿る方が
            // 全件走査より遅い。放送局の指定は channelId の索引が効く
            .andWhere(`${new Date().getTime()} <= program.endAt + 0`)
            .orderBy('program.startAt + 0', 'ASC');

        // あいまい照合・分指定は SQL の半角列/時単位列で正確に表せないため、
        // 他の条件で候補を絞った後にメモリ上で評価する。
        if (option.searchOption.isFuzzy !== true && option.skipLimit !== true) {
            queryBuilder.limit(option.limit);
        }

        const result = await this.promieRetry.run(() => {
            return queryBuilder.getRawAndEntities();
        });

        // overlap を追加
        const entities = result.entities.map((entity, i) => {
            // eslint-disable-next-line no-extra-boolean-cast
            (<any>entity).overlap = Boolean(!!result.raw[i].overlap);

            return <any>entity;
        });
        const filtered = entities.filter(program => {
            if (option.searchOption.isFuzzy === true && !this.matchFuzzyKeywords(program, option.searchOption)) {
                return false;
            }
            if (hasMinuteTimes && !this.matchesTimes(program, option.searchOption)) {
                return false;
            }
            return true;
        });
        return option.skipLimit === true
            ? filtered
            : option.searchOption.isFuzzy === true || hasMinuteTimes
              ? filtered.slice(0, option.limit)
              : filtered;
    }

    private matchFuzzyKeywords(program: Program, option: apid.RuleSearchOption): boolean {
        const matches = (keyword: string, isIgnore: boolean): boolean => {
            const keyOption = this.createKeywordOption(option, isIgnore);
            if (keyOption.regexp) return true; // 正規表現条件は SQL 側で評価
            const terms = keyword
                .trim()
                .split(/\s+/)
                .map(term => StrUtil.normalizeFuzzy(term, keyOption.cs))
                .filter(Boolean);
            if (terms.length === 0) return keyword.trim() === '' || isIgnore;
            const fields: string[] = [];
            if (keyOption.name) fields.push(program.name || '');
            if (keyOption.description) fields.push(program.description || '');
            if (keyOption.extended) fields.push(program.extended || '');
            const normalizedFields = fields.map(field => StrUtil.normalizeFuzzy(field, keyOption.cs));
            if (isIgnore && option.ignoreKeywordMatch === 'any') {
                return !terms.some(term => normalizedFields.some(field => field.includes(term)));
            }
            const found = normalizedFields.some(field => terms.every(term => field.includes(term)));
            return isIgnore ? !found : found;
        };
        if (typeof option.keyword === 'string' && !matches(option.keyword, false)) return false;
        if (typeof option.ignoreKeyword === 'string' && !matches(option.ignoreKeyword, true)) return false;
        return true;
    }

    private setFuzzyCandidateQuery(option: apid.RuleSearchOption, query: FindQuery): void {
        if (option.isFuzzy !== true || typeof option.keyword !== 'string') return;
        const fields = this.createKeywordOption(option, false);
        if (fields.regexp) return;
        const fragments = option.keyword.match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
        const fragment = fragments.sort((a, b) => b.length - a.length)[0];
        if (!fragment || fragment.length < 2) return;
        const normalizedFragment = fragment.normalize('NFKC');
        const katakana = normalizedFragment.replace(/[\u3041-\u3096]/g, char =>
            String.fromCharCode(char.charCodeAt(0) + 0x60),
        );
        const hiragana = katakana.replace(/[\u30a1-\u30f6]/g, char => String.fromCharCode(char.charCodeAt(0) - 0x60));
        const baseValues = [hiragana, katakana, toHalfWidthKana(katakana)].map(value => StrUtil.toHalf(value));
        const values = new Set<string>();
        for (const baseValue of baseValues) {
            const caseVariants = this.expandFuzzyCandidateCaseVariants(baseValue);
            if (caseVariants === null) return;
            for (const value of caseVariants) {
                if (values.has(value) === false && values.size >= ProgramDB.FUZZY_CANDIDATE_VARIANT_LIMIT) return;
                values.add(value);
            }
        }
        const columns = [
            fields.name ? 'halfWidthName' : null,
            fields.description ? "COALESCE(halfWidthDescription,'')" : null,
            fields.extended ? "COALESCE(halfWidthExtended,'')" : null,
        ].filter((column): column is string => column !== null);
        if (columns.length === 0) return;
        const candidateConditions: string[] = [];
        const candidateValues = [...values];
        for (let i = 0; i < candidateValues.length; i++) {
            const valueName = `fuzzyCandidate${i}`;
            query.param[valueName] = `%${candidateValues[i]}%`;
            candidateConditions.push(
                `(${columns.map(column => `${column} ${this.op.getLikeStr(fields.cs)} :${valueName}`).join(' or ')})`,
            );
        }
        query.strs.push(`(${candidateConditions.join(' or ')})`);
    }

    private expandFuzzyCandidateCaseVariants(value: string): string[] | null {
        let variants = [''];
        for (const char of Array.from(value)) {
            // SQLite LIKE folds ASCII case but not Unicode case. Expand non-ASCII cased letters so
            // mixed-case database values are not discarded before the JavaScript fuzzy matcher.
            const choices =
                (char.codePointAt(0) ?? 0) > 0x7f
                    ? [...new Set([char, char.toLowerCase(), char.toUpperCase()])]
                    : [char];
            if (variants.length * choices.length > ProgramDB.FUZZY_CANDIDATE_VARIANT_LIMIT) return null;
            variants = variants.flatMap(prefix => choices.map(choice => prefix + choice));
        }
        return variants;
    }

    private matchesTimes(program: Program, option: apid.RuleSearchOption): boolean {
        const local = DateUtil.getJaDate(new Date(program.startAt));
        const actualDay = local.getDay();
        const actualMinute = local.getHours() * 60 + local.getMinutes();
        const inside = (time: NonNullable<apid.RuleSearchOption['times']>[number]): boolean => {
            const startHour = time.start ?? 0;
            const rangeHour = time.range ?? 24;
            const minuteAware = typeof time.startMinute !== 'undefined' || typeof time.rangeMinute !== 'undefined';
            if (!minuteAware) {
                for (let offset = 0; offset < rangeHour; offset++) {
                    const absoluteHour = startHour + offset;
                    const day = (time.week & (1 << ((actualDay - Math.floor(absoluteHour / 24) + 7) % 7))) !== 0;
                    if (
                        day &&
                        actualMinute >= (absoluteHour % 24) * 60 &&
                        actualMinute < ((absoluteHour % 24) + 1) * 60
                    )
                        return true;
                }
                return false;
            }
            const start = startHour * 60 + (time.startMinute ?? 0);
            const duration = rangeHour * 60 + (time.rangeMinute ?? 0);
            const maxDayOffset = Math.ceil((start + duration) / 1440);
            for (let dayOffset = 0; dayOffset <= maxDayOffset; dayOffset++) {
                const weekDay = (actualDay - dayOffset + 7) % 7;
                const offset = dayOffset * 1440 + actualMinute - start;
                if ((time.week & (1 << weekDay)) !== 0 && offset >= 0 && offset < duration) return true;
            }
            return false;
        };
        const found = option.times?.some(inside) ?? false;
        return option.isTimeExclusion === true ? !found : found;
    }

    private setMinuteTimesQuery(option: apid.RuleSearchOption, query: FindQuery, databaseType: string): void {
        // Minute-based ranges are translated to JST day/minute predicates, keeping full descriptions out of JS.
        // PostgreSQL の整数同士の割り算は切り捨てになる
        const expressions: { [type: string]: { minute: string; day: string } } = {
            mysql: {
                minute: 'MOD((program.startAt DIV 60000) + 540, 1440)',
                day: 'MOD(((program.startAt + 32400000) DIV 86400000) + 4, 7)',
            },
            postgres: {
                minute: 'MOD((program.startAt / 60000) + 540, 1440)',
                day: 'MOD(((program.startAt + 32400000) / 86400000) + 4, 7)',
            },
            sqlite: {
                minute: "CAST(strftime('%H', datetime(program.startAt / 1000, 'unixepoch', '+9 hours')) AS INTEGER) * 60 + CAST(strftime('%M', datetime(program.startAt / 1000, 'unixepoch', '+9 hours')) AS INTEGER)",
                day: "CAST(strftime('%w', datetime(program.startAt / 1000, 'unixepoch', '+9 hours')) AS INTEGER)",
            },
        };
        const { minute, day } = expressions[databaseType] ?? expressions.sqlite;
        const clauses: string[] = [];
        let index = 0;
        for (const time of option.times ?? []) {
            const start = (time.start ?? 0) * 60 + (time.startMinute ?? 0);
            const duration = (time.range ?? 24) * 60 + (time.rangeMinute ?? 0);
            if (duration <= 0) continue;
            let consumed = 0;
            while (consumed < duration) {
                const absolute = start + consumed;
                const dayOffset = Math.floor(absolute / 1440);
                const from = absolute % 1440;
                const length = Math.min(duration - consumed, 1440 - from);
                for (let weekday = 0; weekday < 7; weekday++) {
                    const anchorDay = (weekday - dayOffset + 7) % 7;
                    if ((time.week & (1 << anchorDay)) === 0) continue;
                    const dayParam = `minuteDay${index}`;
                    const fromParam = `minuteFrom${index}`;
                    const toParam = `minuteTo${index}`;
                    query.param[dayParam] = weekday;
                    query.param[fromParam] = from;
                    query.param[toParam] = from + length;
                    clauses.push(`(${day} = :${dayParam} and ${minute} >= :${fromParam} and ${minute} < :${toParam})`);
                    index++;
                }
                consumed += length;
            }
        }
        if (clauses.length === 0) return;
        const condition = `(${clauses.join(' or ')})`;
        query.strs.push(option.isTimeExclusion === true ? `not ${condition}` : condition);
    }

    /**
     * キーワードの検索オプションをセットする
     * @param searchOption: apid.RuleSearchOption
     * @param query: FindQuery
     */
    private setKeywordQuery(searchOption: apid.RuleSearchOption, query: FindQuery): void {
        if (
            typeof searchOption.keyword !== 'undefined' &&
            (searchOption.isFuzzy !== true || searchOption.keyRegExp === true)
        ) {
            this.setKeywordOption(
                searchOption.keyword,
                this.createKeywordOption(searchOption, false),
                'keyword',
                false,
                query,
            );
        }

        if (
            typeof searchOption.ignoreKeyword !== 'undefined' &&
            (searchOption.isFuzzy !== true || searchOption.ignoreKeyRegExp === true)
        ) {
            this.setKeywordOption(
                searchOption.ignoreKeyword,
                this.createKeywordOption(searchOption, true),
                'ignoreKeyword',
                true,
                query,
                searchOption.ignoreKeywordMatch === 'any',
            );
        }
    }

    /**
     * keyword を指定してquery に キーワード検索のオプションをセットする
     * @param keyword: string keyword
     * @param option: KeywordOption
     * @param valueBaseName: string query.param に格納するときのベース名
     * @param isIgnore: boolean 除外キーワードか
     * @param query: FindQuery
     */
    private setKeywordOption(
        keyword: string,
        option: KeywordOption,
        valueBaseName: string,
        isIgnore: boolean,
        query: FindQuery,
        ignoreMatchAny = false,
    ): void {
        const or: string[] = [];
        if (option.name !== true && option.description !== true && option.extended !== true) return;

        if (isIgnore && ignoreMatchAny && option.regexp !== true) {
            const terms = StrUtil.toHalf(keyword)
                .trim()
                .split(/\s+/)
                .filter(term => term.length > 0);
            const columns = [
                option.name ? 'halfWidthName' : null,
                option.description ? "COALESCE(halfWidthDescription,'')" : null,
                option.extended ? "COALESCE(halfWidthExtended,'')" : null,
            ].filter((column): column is string => column !== null);
            for (let i = 0; i < terms.length; i++) {
                const valueName = `${valueBaseName}Any${i}`;
                query.param[valueName] = `%${terms[i]}%`;
                for (const column of columns) {
                    or.push(`${column} ${this.op.getLikeStr(option.cs)} :${valueName}`);
                }
            }
            if (or.length > 0) {
                const anyTermsCondition = DBUtil.createOrQuery(or);
                query.strs.push(`not (${anyTermsCondition})`);
            }
            return;
        }

        if (option.regexp === true) {
            // 正規表現
            const regexp = this.op.getRegexpStr(option.cs);
            const valueName = `${valueBaseName}Regexp`;
            query.param[valueName] = keyword;
            if (option.cs === true) {
                if (option.name === true) {
                    or.push(`CAST(halfWidthName AS BINARY) ${regexp} :${valueName}`);
                }
                if (option.description === true) {
                    or.push(`CAST(COALESCE(halfWidthDescription,'') AS BINARY) ${regexp} :${valueName}`);
                }
                if (option.extended === true) {
                    or.push(`CAST(COALESCE(halfWidthExtended,'') AS BINARY) ${regexp} :${valueName}`);
                }
            } else {
                if (option.name === true) {
                    or.push(`halfWidthName ${regexp} :${valueName}`);
                }
                if (option.description === true) {
                    or.push(`COALESCE(halfWidthDescription,'') ${regexp} :${valueName}`);
                }
                if (option.extended === true) {
                    or.push(`COALESCE(halfWidthExtended,'') ${regexp} :${valueName}`);
                }
            }
        } else {
            // あいまい検索
            const keywords = StrUtil.toHalf(keyword).split(/ /);
            const like = this.op.getLikeStr(option.cs);

            const nameAnd: string[] = [];
            const descriptionAnd: string[] = [];
            const extendedAnd: string[] = [];
            keywords.forEach((str, i) => {
                str = `%${str}%`;

                if (option.name === true) {
                    const valueName = `${valueBaseName}Name${i}`;
                    nameAnd.push(`halfWidthName ${like} :${valueName}`);
                    query.param[valueName] = str;
                }
                if (option.description === true) {
                    const valueName = `${valueBaseName}Description${i}`;
                    descriptionAnd.push(`COALESCE(halfWidthDescription,'') ${like} :${valueName}`);
                    query.param[valueName] = str;
                }
                if (option.extended === true) {
                    const valueName = `${valueBaseName}Extended${i}`;
                    extendedAnd.push(`COALESCE(halfWidthExtended,'') ${like} :${valueName}`);
                    query.param[valueName] = str;
                }
            });

            if (nameAnd.length > 0) {
                or.push(`(${DBUtil.createAndQuery(nameAnd)})`);
            }

            if (descriptionAnd.length > 0) {
                or.push(`(${DBUtil.createAndQuery(descriptionAnd)})`);
            }

            if (extendedAnd.length > 0) {
                or.push(`(${DBUtil.createAndQuery(extendedAnd)})`);
            }
        }

        const orStr = DBUtil.createOrQuery(or);
        query.strs.push(isIgnore ? `(not (${orStr}))` : orStr);
    }

    /**
     * keyword 検査のオプションを生成する
     * @param option: apid.RuleSearchOption
     * @param isIgnore: boolean
     * @return KeywordOption
     */
    private createKeywordOption(option: apid.RuleSearchOption, isIgnore: boolean): KeywordOption {
        const keyOption: KeywordOption = {
            cs: isIgnore ? !!option.ignoreKeyCS : !!option.keyCS,
            regexp: isIgnore ? !!option.ignoreKeyRegExp : !!option.keyRegExp,
            name: isIgnore ? !!option.ignoreName : !!option.name,
            description: isIgnore ? !!option.ignoreDescription : !!option.description,
            extended: isIgnore ? !!option.ignoreExtended : !!option.extended,
        };

        if (this.op.isEnableCS() === false) {
            keyOption.cs = false;
        }
        if (this.op.isEnabledRegexp() === false) {
            keyOption.regexp = false;
        }

        return keyOption;
    }

    /**
     * 放送局の検索オプションをセットする
     * @param searchOption: apid.RuleSearchOption
     * @param query: FindQuery
     */
    private setChannelQuery(searchOption: apid.RuleSearchOption, query: FindQuery): void {
        const queryCount = query.strs.length;
        if (typeof searchOption.channelIds !== 'undefined') {
            // in で channelId を列挙
            this.createInQuery(query, 'channelId', searchOption.channelIds);
        } else {
            // in で channelType 列挙
            const channelTypes: string[] = [];
            if (!!searchOption.GR === true) {
                channelTypes.push('GR');
            }
            if (!!searchOption.BS === true) {
                channelTypes.push('BS');
            }
            if (!!searchOption.CS === true) {
                channelTypes.push('CS');
            }
            if (!!searchOption.SKY === true) {
                channelTypes.push('SKY');
            }
            if (!!searchOption.NW1 === true) {
                channelTypes.push('NW1');
            }
            if (!!searchOption.NW2 === true) {
                channelTypes.push('NW2');
            }
            if (!!searchOption.NW3 === true) {
                channelTypes.push('NW3');
            }
            if (!!searchOption.NW4 === true) {
                channelTypes.push('NW4');
            }
            if (!!searchOption.NW5 === true) {
                channelTypes.push('NW5');
            }
            if (!!searchOption.NW6 === true) {
                channelTypes.push('NW6');
            }
            if (!!searchOption.NW7 === true) {
                channelTypes.push('NW7');
            }
            if (!!searchOption.NW8 === true) {
                channelTypes.push('NW8');
            }
            if (!!searchOption.NW9 === true) {
                channelTypes.push('NW9');
            }
            if (!!searchOption.NW10 === true) {
                channelTypes.push('NW10');
            }
            if (!!searchOption.NW11 === true) {
                channelTypes.push('NW11');
            }
            if (!!searchOption.NW12 === true) {
                channelTypes.push('NW12');
            }
            if (!!searchOption.NW13 === true) {
                channelTypes.push('NW13');
            }
            if (!!searchOption.NW14 === true) {
                channelTypes.push('NW14');
            }
            if (!!searchOption.NW15 === true) {
                channelTypes.push('NW15');
            }
            if (!!searchOption.NW16 === true) {
                channelTypes.push('NW16');
            }
            if (!!searchOption.NW17 === true) {
                channelTypes.push('NW17');
            }
            if (!!searchOption.NW18 === true) {
                channelTypes.push('NW18');
            }
            if (!!searchOption.NW19 === true) {
                channelTypes.push('NW19');
            }
            if (!!searchOption.NW20 === true) {
                channelTypes.push('NW20');
            }
            if (!!searchOption.NW21 === true) {
                channelTypes.push('NW21');
            }
            if (!!searchOption.NW22 === true) {
                channelTypes.push('NW22');
            }
            if (!!searchOption.NW23 === true) {
                channelTypes.push('NW23');
            }
            if (!!searchOption.NW24 === true) {
                channelTypes.push('NW24');
            }
            if (!!searchOption.NW25 === true) {
                channelTypes.push('NW25');
            }
            if (!!searchOption.NW26 === true) {
                channelTypes.push('NW26');
            }
            if (!!searchOption.NW27 === true) {
                channelTypes.push('NW27');
            }
            if (!!searchOption.NW28 === true) {
                channelTypes.push('NW28');
            }
            if (!!searchOption.NW29 === true) {
                channelTypes.push('NW29');
            }
            if (!!searchOption.NW30 === true) {
                channelTypes.push('NW30');
            }
            if (!!searchOption.NW31 === true) {
                channelTypes.push('NW31');
            }
            if (!!searchOption.NW32 === true) {
                channelTypes.push('NW32');
            }
            if (!!searchOption.NW33 === true) {
                channelTypes.push('NW33');
            }
            if (!!searchOption.NW34 === true) {
                channelTypes.push('NW34');
            }
            if (!!searchOption.NW35 === true) {
                channelTypes.push('NW35');
            }
            if (!!searchOption.NW36 === true) {
                channelTypes.push('NW36');
            }
            if (!!searchOption.NW37 === true) {
                channelTypes.push('NW37');
            }
            if (!!searchOption.NW38 === true) {
                channelTypes.push('NW38');
            }
            if (!!searchOption.NW39 === true) {
                channelTypes.push('NW39');
            }
            if (!!searchOption.NW40 === true) {
                channelTypes.push('NW40');
            }
            if (!!searchOption.BS4K === true) {
                channelTypes.push('BS4K');
            }
            if (!!searchOption.CS4K === true) {
                channelTypes.push('CS4K');
            }
            this.createInQuery(query, 'channelType', channelTypes);
        }
        if (searchOption.isChannelExclusion === true && query.strs.length > queryCount) {
            const condition = query.strs.pop();
            if (condition) query.strs.push(`not (${condition})`);
        }
    }

    /**
     * ジャンルの検索オプションをセットする
     * @param option: apid.RuleSearchOption
     * @param query: FindQuery
     */
    private setGenresQuery(option: apid.RuleSearchOption, query: FindQuery): void {
        if (typeof option.genres === 'undefined' || option.genres.length === 0) {
            return;
        }

        const strs: string[] = [];
        for (let i = 0; i < option.genres.length; i++) {
            const genreBaseName = `genre${i}`;
            const subGenreBaseName = `subgenre${i}`;
            query.param[genreBaseName] = option.genres[i].genre;

            if (typeof option.genres[i].subGenre === 'undefined') {
                strs.push(
                    '(' +
                        `COALESCE(genre1, -1) = :${genreBaseName} or ` +
                        `COALESCE(genre2, -1) = :${genreBaseName} or ` +
                        `COALESCE(genre3, -1) = :${genreBaseName}` +
                        ')',
                );
            } else {
                strs.push(
                    '(' +
                        '(' +
                        `COALESCE(genre1, -1) = :${genreBaseName} and ` +
                        `subGenre1 = :${subGenreBaseName}` +
                        ') or ' +
                        '(' +
                        `COALESCE(genre2, -1) = :${genreBaseName} and ` +
                        `subGenre2 = :${subGenreBaseName}` +
                        ') or ' +
                        '(' +
                        `COALESCE(genre3, -1) = :${genreBaseName} and ` +
                        `subGenre3 = :${subGenreBaseName}` +
                        ')' +
                        ')',
                );
                query.param[subGenreBaseName] = option.genres[i].subGenre;
            }
        }

        const condition = DBUtil.createOrQuery(strs);
        query.strs.push(option.isGenreExclusion === true ? `not (${condition})` : condition);
    }

    /**
     * 曜日と時刻レンジの検索オプションをセットする
     * @param searchOption: apid.RuleSearchOption
     * @param query: FindQuery
     */
    private setTimesQuery(option: apid.RuleSearchOption, query: FindQuery): void {
        if (typeof option.times === 'undefined' || option.times.length === 0) {
            return;
        }

        const strs: string[] = [];
        for (let i = 0; i < option.times.length; i++) {
            // 曜日
            const weeks: number[] = [];
            if ((option.times[i].week & 0x01) !== 0) {
                weeks.push(0); // 日
            }
            if ((option.times[i].week & 0x02) !== 0) {
                weeks.push(1); // 月
            }
            if ((option.times[i].week & 0x04) !== 0) {
                weeks.push(2); // 火
            }
            if ((option.times[i].week & 0x08) !== 0) {
                weeks.push(3); // 水
            }
            if ((option.times[i].week & 0x10) !== 0) {
                weeks.push(4); // 木
            }
            if ((option.times[i].week & 0x20) !== 0) {
                weeks.push(5); // 金
            }
            if ((option.times[i].week & 0x40) !== 0) {
                weeks.push(6); // 土
            }

            // 曜日情報がなければ無視
            if (weeks.length === 0) {
                continue;
            }

            // 時刻レンジを曜日と合わせて展開。0時以降に翌曜日を割り当てる。
            const start = option.times[i].start;
            const range = option.times[i].range;
            let queryStr = `week in (:...week${i})`;
            query.param[`week${i}`] = weeks;
            if (typeof start !== 'undefined' && typeof range !== 'undefined') {
                const hourClauses: string[] = [];
                for (let offset = 0; offset < range; offset++) {
                    const absoluteHour = start + offset;
                    const hour = absoluteHour % 24;
                    const dayOffset = Math.floor(absoluteHour / 24);
                    const shiftedWeeks = weeks.map(week => (week + dayOffset) % 7);
                    const weekKey = `week${i}hour${offset}`;
                    const hourKey = `hour${i}hour${offset}`;
                    query.param[weekKey] = shiftedWeeks;
                    query.param[hourKey] = hour;
                    hourClauses.push(`(week in (:...${weekKey}) and startHour = :${hourKey})`);
                }
                queryStr = DBUtil.createOrQuery(hourClauses);
            }

            strs.push(`(${queryStr})`);
        }

        const condition = DBUtil.createOrQuery(strs);
        query.strs.push(option.isTimeExclusion === true ? `not (${condition})` : condition);
    }

    /**
     * 無料放送の検索オプションをセットする
     * @param searchOption: apid.RuleSearchOption
     * @param query: FindQuery
     */
    private setFreeQuery(option: apid.RuleSearchOption, query: FindQuery): void {
        if (!!option.isFree === false) {
            return;
        }

        const column = 'isFree';
        query.strs.push(`isFree = :${column}`);
        query.param[column] = this.op.convertBoolean(true);
    }

    /**
     * 動画最小長の検索オプションをセットする
     * @param searchOption: apid.RuleSearchOption
     * @param query: FindQuery
     */
    private setDurationMinQuery(option: apid.RuleSearchOption, query: FindQuery): void {
        if (typeof option.durationMin === 'undefined') {
            return;
        }

        const column = 'durationMin';
        query.strs.push(`duration >= :${column}`);
        query.param[column] = option.durationMin * 1000;
    }

    /**
     * 動画大長の検索オプションをセットする
     * @param searchOption: apid.RuleSearchOption
     * @param query: FindQuery
     */
    private setDurationMaxQuery(option: apid.RuleSearchOption, query: FindQuery): void {
        if (typeof option.durationMax === 'undefined') {
            return;
        }

        const column = 'durationMax';
        query.strs.push(`duration <= :${column}`);
        query.param[column] = option.durationMax * 1000;
    }

    /**
     * 検索対象期間の検索オプションをセットする
     * @param searchOption: apid.RuleSearchOption
     * @param query: FindQuery
     */
    private setSearchPeriodsQuery(option: apid.RuleSearchOption, query: FindQuery): void {
        if (typeof option.searchPeriods === 'undefined' || option.searchPeriods.length === 0) {
            return;
        }

        const or: string[] = [];
        for (let i = 0; i < option.searchPeriods.length; i++) {
            const startAtColumn = `sarchPeriodsStartAt${i}`;
            const endAtColumn = `sarchPeriodsEndAt${i}`;
            query.param[startAtColumn] = option.searchPeriods[i].startAt;
            query.param[endAtColumn] = option.searchPeriods[i].endAt;

            or.push(`(startAt >= :${startAtColumn} and startAt <= :${endAtColumn})`);
        }

        query.strs.push(DBUtil.createOrQuery(or));
    }

    /**
     * 放送中の番組だけに絞る条件をセットする (開始時刻が指定時刻以前で、終了時刻が指定時刻より後)
     * searchPeriods は開始時刻が期間内の番組を拾うため、放送中の判定には使えない
     * @param onAirAt: apid.UnixtimeMS 判定時刻
     * @param query: FindQuery
     */
    private setOnAirQuery(onAirAt: apid.UnixtimeMS, query: FindQuery): void {
        query.strs.push('program.startAt <= :onAirAt and program.endAt > :onAirAt');
        query.param.onAirAt = onAirAt;
    }

    /**
     * in query セット
     * @param query: FindQuery
     * @param column: 対象カラム名
     * @param values: 列挙する値
     */
    private createInQuery(query: FindQuery, column: string, values: any[]): void {
        if (values.length === 0) {
            return;
        }

        query.strs.push(`${column} in (:...${column})`);
        query.param[column] = values;
    }

    /**
     * overlap 用 query 文字列を生成
     * @param periodToAvoidDuplicate: 重複検索日数
     */
    private createOverlapQueryStr(periodToAvoidDuplicate: number | undefined): string {
        const period =
            typeof periodToAvoidDuplicate !== 'undefined' && periodToAvoidDuplicate > 0
                ? periodToAvoidDuplicate * 24 * 60 * 60 * 1000
                : 0;
        const now = new Date().getTime();
        let str =
            'case when id in ' +
            '(' +
            'select P.id from program as P, recorded_history as R ' +
            'where P.shortName = R.name ' +
            'and P.channelId = R.channelId ';

        // 重複検索日数
        if (period > 0) {
            str += `and R.endAt >= ${now - period} and R.endAt <= ${now} and P.endAt <= (R.endAt + ${period}) `;
        } else {
            str += `and R.endAt <= ${now} `;
        }

        str += ') then 1 else 0 end';

        return str;
    }

    /**
     * channel Id と開始時刻を指定して番組情報を取得する
     * @param channelId: apid.ChannelId
     * @param startAt: apid.UnixtimeMS
     * @return Promise<Program | null>
     */
    public async findChannelIdAndTime(channelId: apid.ChannelId, startAt: apid.UnixtimeMS): Promise<Program | null> {
        const connection = await this.op.getConnection();
        const repository = connection.getRepository(Program);
        const result = await this.promieRetry.run(() => {
            return repository.find({
                where: {
                    channelId: channelId,
                    startAt: LessThanOrEqual(startAt),
                    endAt: MoreThan(startAt),
                },
            });
        });

        if (result.length === 0) return null;
        // 両方当たるのは放送時間未定の EIT と後から始まる補完番組だけ。番組表と同じく補完番組を返す
        return result.find(program => program.source === 'gguide') ?? result[0];
    }

    /**
     * 開始・終了時刻が一致する番組を取得する (同時放送の候補を絞るため)。
     * 開始時刻の索引 (IDX_program_startAt) で絞り、全件は走査しない。
     * @param startAt 開始時刻
     * @param endAt 終了時刻
     * @return Promise<Program[]>
     */
    public async findSameTime(startAt: apid.UnixtimeMS, endAt: apid.UnixtimeMS): Promise<Program[]> {
        const connection = await this.op.getConnection();
        const repository = connection.getRepository(Program);
        return await this.promieRetry.run(() => {
            return repository.find({
                where: {
                    startAt: startAt,
                    endAt: endAt,
                    // 補完番組は表示専用のため候補にしない
                    source: IsNull(),
                },
            });
        });
    }

    /**
     * 放送開始が [from, to) の範囲で、番組名に新番組記号 (「[新]」) を含む番組を返す (C5 の新番組検出)。
     * 開始時刻の索引を使い、番組名の絞り込みは範囲の中だけで行う
     * @param from: apid.UnixtimeMS 範囲の開始 (含む)
     * @param to: apid.UnixtimeMS 範囲の終了 (含まない)
     * @return Promise<Program[]>
     */
    public async findNewMarkedPrograms(from: apid.UnixtimeMS, to: apid.UnixtimeMS): Promise<Program[]> {
        const connection = await this.op.getConnection();
        const repository = connection.getRepository(Program);

        return await this.promieRetry.run(() => {
            return repository.find({
                where: {
                    startAt: And(MoreThanOrEqual(from), LessThan(to)),
                    name: Like('%[新]%'),
                    source: IsNull(),
                },
                order: { startAt: 'ASC' },
            });
        });
    }

    /**
     * 指定した局と開始時刻の範囲から、番組名に keyword を含む番組だけを返す (遅れネットの候補を DB 側で絞る)
     * @param channelIds: apid.ChannelId[] 対象の局
     * @param from: apid.UnixtimeMS 開始時刻の下限 (含む)
     * @param to: apid.UnixtimeMS 開始時刻の上限 (含む)
     * @param keyword: string 番組名の一部 (小文字)
     * @return Promise<Program[]>
     */
    public async findByTitleKeyword(
        channelIds: apid.ChannelId[],
        from: apid.UnixtimeMS,
        to: apid.UnixtimeMS,
        keyword: string,
    ): Promise<Program[]> {
        if (channelIds.length === 0 || keyword.length === 0) return [];
        const connection = await this.op.getConnection();
        const repository = connection.getRepository(Program);
        const pattern = `%${keyword.replace(/[!%_]/g, '!$&')}%`;

        return await this.promieRetry.run(() => {
            return repository
                .createQueryBuilder('p')
                .where('p.channelId IN (:...channelIds)', { channelIds })
                .andWhere('p.source IS NULL')
                .andWhere('p.startAt >= :from AND p.startAt <= :to', { from, to })
                .andWhere("LOWER(p.halfWidthName) LIKE :pattern ESCAPE '!'", { pattern })
                .orderBy('p.startAt', 'ASC')
                .getMany();
        });
    }

    /**
     * 全件取得
     * @return Promise<Program[]>
     */
    public async findAll(): Promise<Program[]> {
        const connection = await this.op.getConnection();
        const repository = connection.getRepository(Program);

        return await this.promieRetry.run(() => {
            return repository.find({
                order: {
                    startAt: 'ASC',
                },
            });
        });
    }

    /**
     * 番組表データ取得
     * @param option: FindScheduleOption | FindScheduleIdOption
     * @return Promise<Program[]>
     */
    public async findSchedule(option: FindScheduleOption | FindScheduleIdOption): Promise<Program[]> {
        const connection = await this.op.getConnection();

        let queryOption: FindOptionsWhere<Program> | FindOptionsWhere<Program>[];

        if (typeof (<FindScheduleIdOption>option).channelId !== 'undefined') {
            queryOption = {
                startAt: LessThanOrEqual(option.endAt),
                endAt: MoreThanOrEqual(option.startAt),
                channelId: (<FindScheduleIdOption>option).channelId,
            };
            if (typeof option.isFree !== 'undefined') {
                queryOption.isFree = option.isFree;
            }
        } else if (
            typeof (<FindScheduleOption>option).types !== 'undefined' &&
            (<FindScheduleOption>option).types.length > 0
        ) {
            queryOption = [];
            for (const type of (<FindScheduleOption>option).types) {
                const op: FindOptionsWhere<Program> = {
                    startAt: LessThanOrEqual(option.endAt),
                    endAt: MoreThanOrEqual(option.startAt),
                    channelType: type,
                };
                if (typeof option.isFree !== 'undefined') {
                    op.isFree = option.isFree;
                }

                queryOption.push(op);
            }
        } else {
            throw new Error('FindScheduleOptionError');
        }

        const repository = connection.getRepository(Program);

        return await this.promieRetry.run(() => {
            return repository.find({
                where: queryOption,
                order: {
                    startAt: 'ASC',
                },
            });
        });
    }

    /**
     * 放映中の番組データを取得
     * @param option: apid.BroadcastingScheduleOption 加算時間 (ms)
     * @return Promise<Program[]>
     */
    public async findBroadcasting(option: apid.BroadcastingScheduleOption): Promise<Program[]> {
        let time = new Date().getTime();
        if (typeof option.time !== 'undefined') {
            time += option.time;
        }

        const connection = await this.op.getConnection();
        const repository = connection.getRepository(Program);

        // 次の番組も必要な場合は、放送中の番組の後ろに続く番組も拾えるよう startAt の上限を広げる
        // (放送局ごとに現在番組の終了時刻が違うため、時間範囲で取ってから呼び出し側で必要な数へ切り詰める)
        const startAtLimit = option.includeNextProgram === true ? time + ProgramDB.NEXT_PROGRAM_SEARCH_TIME : time;

        return await this.promieRetry.run(() => {
            return repository.find({
                where: {
                    startAt: LessThanOrEqual(startAtLimit),
                    endAt: MoreThanOrEqual(time),
                },
                order: {
                    startAt: 'ASC',
                },
            });
        });
    }
}
