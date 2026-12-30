import type { QueryRunner } from 'typeorm';
import { withRestoreTransaction } from '../../DBRestoreUtil';
import { inject, injectable } from 'inversify';
import {
    FindOptionsWhere,
    FindManyOptions,
    In,
    IsNull,
    LessThan,
    LessThanOrEqual,
    MoreThan,
    MoreThanOrEqual,
} from 'typeorm';
import * as apid from '../../../api';
import Reserve from '../../db/entities/Reserve';
import { IReserveUpdateValues } from '../event/IReserveEvent';
import ILogger from '../ILogger';
import ILoggerModel from '../ILoggerModel';
import IPromiseRetry from '../IPromiseRetry';
import IDBOperator from './IDBOperator';
import IReserveDB, {
    IFindRuleOption,
    IFindTimeRangesOption,
    IFindTimeSpecificationOption,
    IGetManualIdsOption,
    IReserveTimeOption,
    RuleIdCountResult,
} from './IReserveDB';

@injectable()
export default class ReserveDB implements IReserveDB {
    // program id を複数指定して引くときの 1 クエリあたりの件数
    private static readonly FIND_PROGRAM_IDS_CHUNK_SIZE = 500;

    private op: IDBOperator;
    private promieRetry: IPromiseRetry;
    private log: ILogger;

    constructor(
        @inject('IDBOperator') op: IDBOperator,
        @inject('IPromiseRetry') promieRetry: IPromiseRetry,
        @inject('ILoggerModel') logger: ILoggerModel,
    ) {
        this.op = op;
        this.promieRetry = promieRetry;
        this.log = logger.getLogger();
    }

    /**
     * バックアップから復元
     * @param items: Reserve[]
     * @return Promise<void>
     */
    public async restore(items: Reserve[], sharedRunner?: QueryRunner): Promise<void> {
        try {
            await withRestoreTransaction(this.op, sharedRunner, async queryRunner => {
                await queryRunner.manager.createQueryBuilder().delete().from(Reserve).execute();
                for (const item of items) await queryRunner.manager.insert(Reserve, item);
            });
        } catch (error) {
            this.log.system.error(`ReserveDB.restore error: failed to restore ${items.length} items`);
            this.log.system.error(error);
            throw new Error('restore error', { cause: error });
        }
    }
    /**
     * 1つだけ挿入
     * @param reserve: Reserve
     * @return inserted id
     */
    public async insertOnce(reserve: Reserve): Promise<apid.ReserveId> {
        const connection = await this.op.getConnection();
        const queryBuilder = connection.createQueryBuilder().insert().into(Reserve).values(reserve);
        const insertedResult = await this.promieRetry.run(() => {
            return queryBuilder.execute();
        });

        return insertedResult.identifiers[0].id;
    }

    /**
     * 1件更新
     * @param reserve: Reserve
     */
    public async updateOnce(reserve: Reserve): Promise<void> {
        const connection = await this.op.getConnection();
        const queryBuilder = connection
            .createQueryBuilder()
            .update(Reserve)
            .set(reserve)
            .where('id = :id', { id: reserve.id });
        await this.promieRetry.run(() => {
            return queryBuilder.execute();
        });
    }

    /**
     * EIT[p/f] 追従中 (前番組の延長などで開始待ち) かを更新する
     * @param reserveId: apid.ReserveId
     * @param isFollowingSchedule: boolean 追従中か
     * @return Promise<void>
     */
    public async updateFollowingSchedule(reserveId: apid.ReserveId, isFollowingSchedule: boolean): Promise<void> {
        const connection = await this.op.getConnection();
        const queryBuilder = connection
            .createQueryBuilder()
            .update(Reserve)
            .set({ isFollowingSchedule: isFollowingSchedule })
            .where('id = :id', { id: reserveId });
        await this.promieRetry.run(() => {
            return queryBuilder.execute();
        });
    }

    /** Planner 用の終了時刻を、予約のスナップショットが一致するときだけ延長する。 */
    public async updatePlannedEndAt(
        reserveId: apid.ReserveId,
        plannedEndAt: number,
        expected: Pick<Reserve, 'programId' | 'startAt' | 'endAt' | 'updateTime' | 'plannedEndAt'>,
    ): Promise<boolean> {
        if (
            expected.programId === null ||
            ![reserveId, expected.programId, expected.startAt, expected.endAt, expected.updateTime, plannedEndAt].every(
                Number.isSafeInteger,
            ) ||
            (expected.plannedEndAt !== null && !Number.isSafeInteger(expected.plannedEndAt)) ||
            plannedEndAt <= Math.max(expected.startAt, expected.plannedEndAt ?? expected.startAt) ||
            plannedEndAt > expected.endAt
        ) {
            return false;
        }

        const connection = await this.op.getConnection();
        const queryBuilder = connection
            .createQueryBuilder()
            .update(Reserve)
            .set({ plannedEndAt })
            .where('id = :id', { id: reserveId })
            .andWhere('programId = :programId', { programId: expected.programId })
            .andWhere('startAt = :startAt', { startAt: expected.startAt })
            .andWhere('endAt = :endAt', { endAt: expected.endAt })
            .andWhere('updateTime = :updateTime', { updateTime: expected.updateTime })
            .andWhere('isTimeUndefined = :isTimeUndefined', { isTimeUndefined: true })
            .andWhere('isSkip = :isSkip', { isSkip: false })
            .andWhere('isOverlap = :isOverlap', { isOverlap: false });

        if (expected.plannedEndAt === null) {
            queryBuilder.andWhere('plannedEndAt IS NULL');
        } else {
            queryBuilder.andWhere('plannedEndAt = :previousPlannedEndAt', {
                previousPlannedEndAt: expected.plannedEndAt,
            });
        }

        const result = await this.promieRetry.run(() => queryBuilder.execute());
        return result.affected === 1;
    }

    /**
     * delete, insert, update をまとめて行う
     * @param values: IReserveUpdateValues
     */
    public async updateMany(values: IReserveUpdateValues): Promise<void> {
        const connection = await this.op.getConnection();
        const queryRunner = connection.createQueryRunner();

        // start transaction
        await queryRunner.startTransaction();

        let hasError = false;
        try {
            // delete
            if (typeof values.delete !== 'undefined' && values.delete.length > 0) {
                const deleteIds = values.delete.map(d => {
                    return d.id;
                });
                await queryRunner.manager.delete(Reserve, deleteIds);
            }

            // insert
            if (typeof values.insert !== 'undefined' && values.insert.length > 0) {
                for (const newReserve of values.insert) {
                    const result = await queryRunner.manager.insert(Reserve, newReserve);

                    // set inserted id
                    newReserve.id = result.identifiers[0].id;
                }
            }

            // update
            if (typeof values.update !== 'undefined' && values.update.length > 0) {
                for (const u of values.update) {
                    await queryRunner.manager.update(Reserve, u.id, u);
                }
            }

            await queryRunner.commitTransaction();
        } catch (err: any) {
            const deleteIds = (values.delete ?? []).map(d => d.id);
            const insertCount = values.insert?.length ?? 0;
            const updateIds = (values.update ?? []).map(u => u.id);
            this.log.system.error(
                `ReserveDB.updateMany error: delete=[${deleteIds.join(',')}] insertCount=${insertCount} update=[${updateIds.join(',')}]`,
            );
            this.log.system.error(err);
            hasError = true;
            await queryRunner.rollbackTransaction();
        } finally {
            await queryRunner.release();
        }

        if (hasError === true) {
            throw new Error('ReserveUpdateManyError');
        }
    }

    /**
     * 指定した id の予約情報を取得する
     * @param reserveId: apid.ReserveId
     * @return Promise<Reserve | null>
     */
    public async findId(reserveId: apid.ReserveId): Promise<Reserve | null> {
        const connection = await this.op.getConnection();

        const queryBuilder = await connection.getRepository(Reserve);

        const result = await this.promieRetry.run(() => {
            return queryBuilder.findOne({
                where: { id: reserveId },
            });
        });

        return typeof result === 'undefined' ? null : result;
    }

    /**
     * 全件取得
     * @param option: GetReserveOption
     * @return Promise<Reserve[]>
     */
    public async findAll(option: apid.GetReserveOption): Promise<[Reserve[], number]> {
        const connection = await this.op.getConnection();

        const queryBuilder = await connection.getRepository(Reserve);

        return await this.promieRetry.run(() => {
            return queryBuilder.findAndCount(this.createFindOption(option));
        });
    }

    /** 省電力判定用に、未来の通常予約を開始時刻順で1件取得する */
    public async findNextUpcomingForPower(now: number): Promise<Reserve | null> {
        const connection = await this.op.getConnection();
        const repository = connection.getRepository(Reserve);
        return (
            (await this.promieRetry.run(() =>
                repository.findOne({
                    where: { startAt: MoreThan(now), isConflict: false, isSkip: false },
                    order: { startAt: 'ASC' },
                }),
            )) ?? null
        );
    }

    /** ストレージ見積もり用に未来の予約を開始時刻順で取得する */
    public async findFutureForStorage(now: number): Promise<Reserve[]> {
        const connection = await this.op.getConnection();
        const repository = connection.getRepository(Reserve);
        return this.promieRetry.run(() =>
            repository.find({ where: { startAt: MoreThan(now) }, order: { startAt: 'ASC' } }),
        );
    }

    private createFindOption(option: apid.GetReserveOption): FindManyOptions<Reserve> {
        const findConditions: FindOptionsWhere<Reserve> = {};
        this.setReserveTypeOption(option.type, findConditions);

        if (typeof option.ruleId !== 'undefined') {
            findConditions.ruleId = option.ruleId;
        }

        const findOption: FindManyOptions<Reserve> = {
            where: findConditions,
        };

        if (typeof option.offset !== 'undefined') {
            findOption.skip = option.offset;
        }

        if (typeof option.limit !== 'undefined') {
            findOption.take = option.limit;
        }

        findOption.order = {
            startAt: 'ASC',
        };

        return findOption;
    }

    private setReserveTypeOption(
        type: apid.GetReserveType | undefined,
        findConditions: FindOptionsWhere<Reserve>,
    ): void {
        if (type === 'normal') {
            findConditions.isConflict = false;
            findConditions.isSkip = false;
            findConditions.isOverlap = false;
        } else if (type === 'conflict') {
            findConditions.isConflict = true;
            findConditions.isSkip = false;
            findConditions.isOverlap = false;
        } else if (type === 'skip') {
            findConditions.isConflict = false;
            findConditions.isSkip = true;
            findConditions.isOverlap = false;
        } else if (type === 'overlap') {
            findConditions.isConflict = false;
            findConditions.isSkip = false;
            findConditions.isOverlap = true;
        }
    }

    /**
     * オプションで指定した時刻間の予約情報を取得する
     * @param option: GetReserveListsOption
     * @return Promise<Reserve[]>
     */
    public async findLists(option?: apid.GetReserveListsOption): Promise<Reserve[]> {
        const connection = await this.op.getConnection();
        const queryBuilder = connection.getRepository(Reserve);

        return await this.promieRetry.run(() => {
            return typeof option === 'undefined'
                ? queryBuilder.find()
                : queryBuilder.find(this.createFindListOption(option));
        });
    }

    private createFindListOption(option: apid.GetReserveListsOption): FindManyOptions<Reserve> {
        const findConditions: FindOptionsWhere<Reserve> = {
            startAt: LessThanOrEqual((<apid.GetReserveListsOption>option).endAt),
            endAt: MoreThanOrEqual((<apid.GetReserveListsOption>option).startAt),
        };

        return { where: findConditions };
    }

    /**
     * program id を指定して検索
     * @param programId program id
     * @return Promise<Reserve[]>
     */
    public async findProgramId(programId: apid.ProgramId): Promise<Reserve[]> {
        const connection = await this.op.getConnection();
        const queryBuilder = connection.getRepository(Reserve);

        return await this.promieRetry.run(() => {
            return queryBuilder.find({
                where: { programId: programId },
            });
        });
    }

    /**
     * 同じ局・番組名に番組指定予約を持つルールを取得する。
     * @param channelId 放送局 ID
     * @param shortName 重複チェック用番組名
     * @return Promise<apid.RuleId[]> 重複しないルール ID
     */
    public async findRuleIdsByChannelAndShortName(
        channelId: apid.ChannelId,
        shortName: string,
    ): Promise<apid.RuleId[]> {
        const connection = await this.op.getConnection();
        const repository = connection.getRepository(Reserve);
        const reserves = await this.promieRetry.run(() => {
            return repository
                .createQueryBuilder('reserve')
                .select('reserve.ruleId', 'ruleId')
                .distinct(true)
                .where('reserve.channelId = :channelId', { channelId })
                .andWhere('reserve.shortName = :shortName', { shortName })
                .andWhere('reserve.isTimeSpecified = :isTimeSpecified', { isTimeSpecified: false })
                .andWhere('reserve.isEventRelay = :isEventRelay', { isEventRelay: false })
                .andWhere('reserve.ruleId IS NOT NULL')
                .andWhere('reserve.programId IS NOT NULL')
                .getRawMany<{ ruleId: apid.RuleId }>();
        });
        return reserves.map(reserve => reserve.ruleId);
    }

    /**
     * program id を複数指定して検索する。
     * EPG 更新で変更のあった番組の予約だけを追従させるために使う
     * @param programIds: apid.ProgramId[]
     * @return Promise<Reserve[]>
     */
    public async findProgramIds(programIds: apid.ProgramId[]): Promise<Reserve[]> {
        if (programIds.length === 0) {
            return [];
        }

        const connection = await this.op.getConnection();
        const repository = connection.getRepository(Reserve);

        // SQL の IN が長くなりすぎないよう分割して引く
        const results: Reserve[] = [];
        for (let i = 0; i < programIds.length; i += ReserveDB.FIND_PROGRAM_IDS_CHUNK_SIZE) {
            const chunk = programIds.slice(i, i + ReserveDB.FIND_PROGRAM_IDS_CHUNK_SIZE);
            const reserves = await this.promieRetry.run(() => {
                return repository.find({
                    where: { programId: In(chunk) },
                });
            });
            results.push(...reserves);
        }

        return results;
    }

    /**
     * 指定した時間帯の予約情報を取得する
     * @param option: IFindTimeRangesOption
     * @return Promise<Reserve[]>
     */
    public async findTimeRanges(option: IFindTimeRangesOption): Promise<Reserve[]> {
        // times が空か
        if (option.times.length === 0) {
            return [];
        }

        const connection = await this.op.getConnection();

        let queryBuilder = await connection.getRepository(Reserve).createQueryBuilder('reserve');

        // option.times の重複を削除
        const newTimes: IReserveTimeOption[] = [];
        const timeIndex: { [key: string]: boolean } = {};
        for (const time of option.times) {
            const key = time.startAt.toString() + time.endAt.toString();
            if (typeof timeIndex[key] === 'undefined') {
                timeIndex[key] = true;
                newTimes.push(time);
            }
        }
        option.times = newTimes;

        // option.times の連続した時間を一つにまとめる
        option.times = option.times.reduce(
            (acc, cur, index) => {
                if (index === 0) {
                    return acc;
                }
                if (acc[acc.length - 1].endAt === cur.startAt) {
                    acc[acc.length - 1].endAt = cur.endAt;
                } else {
                    acc.push(cur);
                }
                return acc;
            },
            option.times.slice(0, 1),
        );

        // times
        let timesQuery = '';
        const timesValues: any = {};
        option.times.forEach((time, i) => {
            const startAtName = `startAt${i}`;
            const endAtName = `endAt${i}`;
            const baseQuery = `(reserve.endAt >= :${startAtName} and reserve.startAt < :${endAtName})`;
            timesQuery += i === option.times.length - 1 ? baseQuery : `${baseQuery} or `;

            timesValues[startAtName] = time.startAt;
            timesValues[endAtName] = time.endAt;
        });
        queryBuilder = queryBuilder.where(`(${timesQuery})`, timesValues);

        // isSkip
        if (option.hasSkip === false) {
            queryBuilder = queryBuilder.andWhere('reserve.isSkip = :isSkip', {
                isSkip: false,
            });
        }

        // isConflict
        if (option.hasConflict === false) {
            queryBuilder = queryBuilder.andWhere('reserve.isConflict = :isConflict', {
                isConflict: false,
            });
        }

        // isOverlap
        if (option.hasOverlap === false) {
            queryBuilder = queryBuilder.andWhere('reserve.isOverlap = :isOverlap', {
                isOverlap: false,
            });
        }

        // 指定された ruleId の除外
        if (typeof option.excludeRuleId !== 'undefined') {
            queryBuilder = queryBuilder.andWhere('(reserve.ruleId <> :ruleId or reserve.ruleId is null)', {
                ruleId: option.excludeRuleId,
            });
        }

        // 指定された予約 id の除外
        if (typeof option.excludeReserveId !== 'undefined') {
            queryBuilder = queryBuilder.andWhere('reserve.id <> :reserveId', {
                reserveId: option.excludeReserveId,
            });
        }

        queryBuilder = queryBuilder.orderBy('reserve.startAt', 'ASC');

        return await this.promieRetry.run(() => {
            return queryBuilder.getMany();
        });
    }

    /**
     * 指定した ruleId の予約情報を取り出す
     * @param option IFindRuleOption
     */
    public async findRuleId(option: IFindRuleOption): Promise<Reserve[]> {
        const connection = await this.op.getConnection();

        const whereOption: FindOptionsWhere<Reserve> = { ruleId: option.ruleId };
        if (option.hasSkip === false) {
            whereOption.isSkip = false;
        }
        if (option.hasConflict === false) {
            whereOption.isConflict = false;
        }
        if (option.hasOverlap === false) {
            whereOption.isOverlap = false;
        }
        if (option.hasEventRelay === false) {
            whereOption.isEventRelay = false;
        }

        const queryBuilder = connection.getRepository(Reserve);

        return await this.promieRetry.run(() => {
            return queryBuilder.find({
                where: whereOption,
                order: {
                    startAt: 'ASC',
                },
            });
        });
    }

    /**
     * baseTime で指定した時間より古い予約を取得する
     * @param baseTime: apid.UnixtimeMS
     * @return Promise<Reserve[]>
     */
    public async findOldTime(baseTime: apid.UnixtimeMS): Promise<Reserve[]> {
        const connection = await this.op.getConnection();
        const queryBuilder = connection.getRepository(Reserve);

        return await this.promieRetry.run(() => {
            return queryBuilder.find({
                where: {
                    endAt: LessThan(baseTime),
                },
            });
        });
    }

    /**
     * 時刻指定予約を検索する
     * @param option: IFindTimeSpecificationOption
     * @return Promise<Reserve | null>
     */
    public async findTimeSpecification(option: IFindTimeSpecificationOption): Promise<Reserve | null> {
        const connection = await this.op.getConnection();

        const queryBuilder = connection.getRepository(Reserve);
        const result = await this.promieRetry.run(() => {
            return queryBuilder.findOne({
                where: {
                    channelId: option.channelId,
                    startAt: option.startAt,
                    endAt: option.endAt,
                    ruleId: IsNull(),
                },
            });
        });

        return typeof result === 'undefined' ? null : result;
    }

    /**
     * 手動予約の reserve id を取得する
     * @param option: IGetManualIdsOption
     */
    public async getManualIds(option: IGetManualIdsOption): Promise<apid.ReserveId[]> {
        const connection = await this.op.getConnection();

        let queryBuilder = connection
            .createQueryBuilder()
            .select('reserve.id')
            .from(Reserve, 'reserve')
            .where('reserve.ruleId is null');

        if (option.hasTimeReserve === false) {
            queryBuilder = queryBuilder.andWhere('reserve.programId is not null');
        }

        queryBuilder = queryBuilder.orderBy('reserve.id', 'ASC');
        const result = await this.promieRetry.run(() => {
            return queryBuilder.getMany();
        });

        return result.map(r => {
            return r.id;
        });
    }

    /**
     * ルール予約によってイベントリレーで予約された reserve id を取得する
     * @returns Promise<apid.ReserveId[]>
     */
    public async getRuleEventRelayIds(): Promise<apid.ReserveId[]> {
        const connection = await this.op.getConnection();

        const queryBuilder = connection
            .createQueryBuilder()
            .select('reserve.id')
            .from(Reserve, 'reserve')
            .andWhere('reserve.ruleId is not null')
            .andWhere('reserve.isEventRelay = :isEventRelay', { isEventRelay: this.op.convertBoolean(true) })
            .orderBy('reserve.id', 'ASC');

        const result = await this.promieRetry.run(() => {
            return queryBuilder.getMany();
        });

        return result.map(r => {
            return r.id;
        });
    }

    /**
     * ruleId を指定して予約数をカウントする
     * @param ruleIds: apid.RuleId[]
     * @param type: apid.GetReserveType
     * @return Promise<RuleIdCountResult[]>
     */
    public async countRuleIds(ruleIds: apid.RuleId[], type: apid.GetReserveType): Promise<RuleIdCountResult[]> {
        const connection = await this.op.getConnection();

        const whereOption: FindOptionsWhere<Reserve> = {
            ruleId: In(ruleIds),
        };
        this.setReserveTypeOption(type, whereOption);

        const queryBuilder = connection
            .getRepository(Reserve)
            .createQueryBuilder('reserve')
            .select('reserve.ruleId', 'ruleId')
            .addSelect('count(reserve.ruleId)', 'ruleIdCnt')
            .where(whereOption)
            .groupBy('ruleId');

        return await this.promieRetry.run(() => {
            return queryBuilder.getRawMany();
        });
    }
}
