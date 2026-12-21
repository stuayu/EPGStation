import type { QueryRunner } from 'typeorm';
import { withRestoreTransaction } from '../../DBRestoreUtil';
import { inject, injectable } from 'inversify';
import { Brackets, DataSource, In, IsNull, Not, SelectQueryBuilder } from 'typeorm';
import * as apid from '../../../api';
import Recorded from '../../db/entities/Recorded';
import RecordedSeriesLink from '../../db/entities/RecordedSeriesLink';
import Series from '../../db/entities/Series';
import SeriesPendingMatch from '../../db/entities/SeriesPendingMatch';
import SeriesEpisode from '../../db/entities/SeriesEpisode';
import SeriesRepairRecord from '../../db/entities/SeriesRepairRecord';
import Thumbnail from '../../db/entities/Thumbnail';
import VideoFile from '../../db/entities/VideoFile';
import WatchHistory from '../../db/entities/WatchHistory';
import DropLogFile from '../../db/entities/DropLogFile';
import RecordingSession from '../../db/entities/RecordingSession';
import { isFeatureEnabled } from '../FeatureFlags';
import IConfiguration from '../IConfiguration';
import RecordedKeywordSearch, { buildRecordedKeywordSearchPlan } from '../recorded/RecordedKeywordSearch';
import ILogger from '../ILogger';
import ILoggerModel from '../ILoggerModel';
import IPromiseRetry from '../IPromiseRetry';
import IDBOperator from './IDBOperator';
import IRecordedDB, {
    DlnaChannelFolderRow,
    DlnaSeriesFolderRow,
    DlnaThumbnailRow,
    DlnaVideoFileFilter,
    DlnaVideoFileRow,
    FindAllOption,
    RecordedChannelUpdateValues,
    RecordedColumnOption,
    RecordedProgramUpdateValues,
    RecordedResultUpdateValues,
    SeriesBackfillCandidateRow,
    SeriesBackfillFilter,
    SeriesRepairCandidateRow,
    SeriesRepairFilter,
} from './IRecordedDB';
import IRecordedTagDB from './IRecordedTagDB';

@injectable()
export default class RecordedDB implements IRecordedDB {
    // DLNA 公開対象の録画状態 (録画完了・部分録画・旧データの null)。失敗・録画中は含めない
    private static readonly DLNA_PUBLISHABLE_STATUSES: string[] = ['completed', 'partial'];

    private op: IDBOperator;
    private promieRetry: IPromiseRetry;
    private config: IConfiguration;
    private recordedTagDB: IRecordedTagDB;
    private log: ILogger;

    constructor(
        @inject('IDBOperator') op: IDBOperator,
        @inject('IPromiseRetry') promieRetry: IPromiseRetry,
        @inject('IConfiguration') config: IConfiguration,
        @inject('IRecordedTagDB') recordedTagDB: IRecordedTagDB,
        @inject('ILoggerModel') logger: ILoggerModel,
    ) {
        this.op = op;
        this.promieRetry = promieRetry;
        this.config = config;
        this.recordedTagDB = recordedTagDB;
        this.log = logger.getLogger();
    }

    /**
     * バックアップから復元
     * @param items: Recorded[]
     * @return Promise<void>
     */
    public async restore(items: Recorded[], sharedRunner?: QueryRunner): Promise<void> {
        try {
            await withRestoreTransaction(this.op, sharedRunner, async queryRunner => {
                await queryRunner.manager.createQueryBuilder().delete().from(Thumbnail).execute();
                await queryRunner.manager.createQueryBuilder().delete().from(VideoFile).execute();
                await queryRunner.manager.createQueryBuilder().delete().from(RecordedSeriesLink).execute();
                await queryRunner.manager.createQueryBuilder().delete().from(SeriesPendingMatch).execute();
                await queryRunner.manager.createQueryBuilder().delete().from(Recorded).execute();
                for (const item of items) await queryRunner.manager.insert(Recorded, item);
            });
        } catch (error) {
            this.log.system.error(`RecordedDB.restore error: failed to restore ${items.length} items`);
            this.log.system.error(error);
            throw new Error('restore error', { cause: error });
        }
    }
    /**
     * 録画番組情報を 1 件挿入
     * @param recorded: Recorded
     * @return inserted id
     */
    public async insertOnce(recorded: Recorded): Promise<apid.RecordedId> {
        const connection = await this.op.getConnection();
        const queryBuilder = connection.createQueryBuilder().insert().into(Recorded).values(recorded);
        const insertedResult = await this.promieRetry.run(() => {
            return queryBuilder.execute();
        });

        return insertedResult.identifiers[0].id;
    }

    /**
     * 録画番組情報の更新
     * @param recorded: Recorded
     * @return Promise<void>
     */
    public async updateOnce(recorded: Recorded): Promise<void> {
        const connection = await this.op.getConnection();
        const queryBuilder = connection.createQueryBuilder().update(Recorded).set(recorded).where({ id: recorded.id });
        await this.promieRetry.run(() => {
            return queryBuilder.execute();
        });
    }

    /**
     * 放送局の情報 (channelId と表示名) を更新する。
     * TS 解析で放送局が特定できた録画に対して使う
     * @param recordedId: apid.RecordedId
     * @param values: RecordedChannelUpdateValues
     * @return Promise<void>
     */
    public async updateChannel(recordedId: apid.RecordedId, values: RecordedChannelUpdateValues): Promise<void> {
        const connection = await this.op.getConnection();
        const queryBuilder = connection.createQueryBuilder().update(Recorded).set(values).where({ id: recordedId });
        await this.promieRetry.run(() => {
            return queryBuilder.execute();
        });
    }

    /**
     * 録画結果を更新する。
     * @param recordedId: apid.RecordedId
     * @param values: RecordedResultUpdateValues
     * @return Promise<void>
     */
    public async updateRecordingResult(recordedId: apid.RecordedId, values: RecordedResultUpdateValues): Promise<void> {
        const connection = await this.op.getConnection();
        await this.promieRetry.run(() =>
            connection.createQueryBuilder().update(Recorded).set(values).where({ id: recordedId }).execute(),
        );
    }

    /**
     * 指定した録画情報の番組情報 (概要・詳細・ジャンル・映像音声情報) を更新する。
     * TS 解析から未設定の項目を補完する用途で使う
     * @param recordedId: apid.RecordedId
     * @param values: RecordedProgramUpdateValues 更新する項目だけを持つオブジェクト
     * @return Promise<void>
     */
    public async updateProgramInfo(recordedId: apid.RecordedId, values: RecordedProgramUpdateValues): Promise<void> {
        if (Object.keys(values).length === 0) {
            return;
        }

        const connection = await this.op.getConnection();
        const queryBuilder = connection.createQueryBuilder().update(Recorded).set(values).where({ id: recordedId });
        await this.promieRetry.run(() => {
            return queryBuilder.execute();
        });
    }

    /**
     * 指定した録画情報の isRecording を false に
     * @param recordedId: apid.RecordedId
     * @return Promise<void>
     */
    public async removeRecording(recordedId: apid.RecordedId): Promise<void> {
        const recorded = await this.findId(recordedId);
        if (recorded === null) {
            throw new Error('RecordedIsNull');
        }

        // すでに有効か
        if (recorded.isRecording === false) {
            return;
        }

        const connection = await this.op.getConnection();
        const queryBuilder = connection
            .createQueryBuilder()
            .update(Recorded)
            .set({
                isRecording: false,
            })
            .where({ id: recordedId });
        await this.promieRetry.run(() => {
            return queryBuilder.execute();
        });
    }

    /**
     * 指定した drop log file id を削除する
     * @param dropLogFileId: apid,DropLogFileId
     * @return Promise<void>
     */
    public async removeDropLogFileId(dropLogFileId: apid.DropLogFileId): Promise<void> {
        const connection = await this.op.getConnection();
        const queryBuilder = connection
            .createQueryBuilder()
            .update(Recorded)
            .set({
                dropLogFileId: null,
            })
            .where({ dropLogFileId: dropLogFileId });
        await this.promieRetry.run(() => {
            return queryBuilder.execute();
        });
    }

    /**
     * 指定した録画のドロップログ ID を設定する
     * @param recordedId: apid.RecordedId
     * @param dropLogFileId: apid.DropLogFileId
     */
    public async updateDropLogFileId(recordedId: apid.RecordedId, dropLogFileId: apid.DropLogFileId): Promise<void> {
        const connection = await this.op.getConnection();
        const queryBuilder = connection
            .createQueryBuilder()
            .update(Recorded)
            .set({
                dropLogFileId: dropLogFileId,
            })
            .where({ id: recordedId });
        await this.promieRetry.run(() => {
            return queryBuilder.execute();
        });
    }

    /**
     * 指定した ruleId を削除する
     * @param ruleId: apid.RuleId
     * @return Promise<void>
     */
    public async removeRuleId(ruleId: apid.RuleId): Promise<void> {
        const connection = await this.op.getConnection();
        const queryBuilder = connection
            .createQueryBuilder()
            .update(Recorded)
            .set({
                ruleId: null,
            })
            .where({ ruleId: ruleId });
        await this.promieRetry.run(() => {
            return queryBuilder.execute();
        });
    }

    /**
     * 保護状態を変更する
     * @param recordedId: apid.RecordedId
     * @param isProtect: boolean
     * @return Promise<void>
     */
    public async changeProtect(recordedId: apid.RecordedId, isProtect: boolean): Promise<void> {
        const recorded = await this.findId(recordedId);
        if (recorded === null) {
            throw new Error('RecordedIsNull');
        }

        // すでに同じ状態であれば何もしない
        if (recorded.isProtected === isProtect) {
            return;
        }

        const connection = await this.op.getConnection();
        const queryBuilder = connection
            .createQueryBuilder()
            .update(Recorded)
            .set({
                isProtected: isProtect,
            })
            .where({ id: recordedId });
        await this.promieRetry.run(() => {
            return queryBuilder.execute();
        });
    }

    /**
     * 指定した録画番組情報を 1 件削除
     * @param recordedId: apid.RecordedId
     * @return Promise<void>
     */
    public async deleteOnce(recordedId: apid.RecordedId): Promise<void> {
        const connection = await this.op.getConnection();
        // シリーズ管理系の孤立行 (recorded_series_link / series_pending_match) を残さないよう先に削除する
        await this.promieRetry.run(() => {
            return connection.createQueryBuilder().delete().from(RecordedSeriesLink).where({ recordedId }).execute();
        });
        await this.promieRetry.run(() => {
            return connection.createQueryBuilder().delete().from(SeriesPendingMatch).where({ recordedId }).execute();
        });
        const queryBuilder = connection.createQueryBuilder().delete().from(Recorded).where({
            id: recordedId,
        });
        await this.promieRetry.run(() => {
            return queryBuilder.execute();
        });
    }

    /**
     * 録画と関連データを 1 トランザクションで削除する
     * @param recordedId: apid.RecordedId
     * @param dropLogFileId: apid.DropLogFileId | null
     * @return Promise<void>
     */
    public async deleteRecordedWithRelatedData(
        recordedId: apid.RecordedId,
        dropLogFileId: apid.DropLogFileId | null,
    ): Promise<void> {
        const connection = await this.op.getConnection();
        const queryRunner = connection.createQueryRunner();
        await queryRunner.startTransaction();
        try {
            await queryRunner.manager.delete(WatchHistory, { recordedId });
            await queryRunner.manager.delete(Thumbnail, { recordedId });
            await queryRunner.manager.delete(VideoFile, { recordedId });
            await queryRunner.manager.delete(RecordedSeriesLink, { recordedId });
            await queryRunner.manager.delete(SeriesPendingMatch, { recordedId });
            await queryRunner.manager.delete(RecordingSession, { recordedId });
            await queryRunner.manager.delete(Recorded, { id: recordedId });
            if (dropLogFileId !== null) {
                await queryRunner.manager.delete(DropLogFile, { id: dropLogFileId });
            }
            await queryRunner.commitTransaction();
        } catch (err) {
            await queryRunner.rollbackTransaction();
            throw err;
        } finally {
            await queryRunner.release();
        }
    }

    /**
     * id を指定して録画番組情報取得
     * @param recordedId: apid.RecordedId
     * @return Recorded
     */
    public async findId(recordedId: apid.RecordedId): Promise<Recorded | null> {
        const connection = await this.op.getConnection();

        const queryBuilder = connection
            .getRepository(Recorded)
            .createQueryBuilder('recorded')
            .where({ id: recordedId })
            .leftJoinAndSelect('recorded.videoFiles', 'videoFiles')
            .leftJoinAndSelect('recorded.thumbnails', 'thumbnails')
            .leftJoinAndSelect('recorded.dropLogFile', 'dropLogFile')
            .leftJoinAndSelect('recorded.tags', 'tags');
        const result = await this.promieRetry.run(() => {
            return queryBuilder.getMany();
        });

        return result.length === 0 ? null : result[0];
    }

    /**
     * id を複数指定して番組情報を取得する
     * @param recordedIds: apid.RecordedId[]
     * @return Promise<Recorded[]>
     */
    public async findIds(
        recordedIds: apid.RecordedId[],
        columnOption?: RecordedColumnOption,
        isReverse?: boolean,
    ): Promise<Recorded[]> {
        if (recordedIds.length === 0) {
            return [];
        }

        const connection = await this.op.getConnection();

        let queryBuilder = connection
            .getRepository(Recorded)
            .createQueryBuilder('recorded')
            .where({ id: In(recordedIds) });

        if (typeof columnOption === 'undefined') {
            queryBuilder = queryBuilder
                .leftJoinAndSelect('recorded.videoFiles', 'videoFiles')
                .leftJoinAndSelect('recorded.thumbnails', 'thumbnails');
        } else {
            // videoFile
            if (columnOption.isNeedVideoFiles === true) {
                queryBuilder = queryBuilder.leftJoinAndSelect('recorded.videoFiles', 'videoFiles');
            }
            // thumbnail
            if (columnOption.isNeedThumbnails === true) {
                queryBuilder = queryBuilder.leftJoinAndSelect('recorded.thumbnails', 'thumbnails');
            }
            // dropLogFile
            if (columnOption.isNeedsDropLog === true) {
                queryBuilder = queryBuilder.leftJoinAndSelect('recorded.dropLogFile', 'dropLogFile');
            }

            // tags
            if (columnOption.isNeedTags === true) {
                queryBuilder = queryBuilder.leftJoinAndSelect('recorded.tags', 'tags');
            }
        }

        queryBuilder = queryBuilder.orderBy('recorded.startAt', isReverse ? 'ASC' : 'DESC');

        const result = await this.promieRetry.run(() => {
            return queryBuilder.getMany();
        });

        return result;
    }

    /**
     * 全件取得
     * @param option: FindAllOption
     * @param columnOption: RecordedColumnOption
     * @return Promise<[Recorded[], number]>
     */
    public async findAll(option: FindAllOption, columnOption: RecordedColumnOption): Promise<[Recorded[], number]> {
        const connection = await this.op.getConnection();

        let queryBuilder = connection.getRepository(Recorded).createQueryBuilder('recorded');

        const querys: { query: string; values: any }[] = [];

        // is recording
        if (typeof option.isRecording !== 'undefined') {
            querys.push({
                query: 'recorded.isRecording = :isRecording',
                values: {
                    isRecording: option.isRecording,
                },
            });
        }

        // rule id
        if (typeof option.ruleId !== 'undefined') {
            if (option.ruleId === 0) {
                querys.push({
                    query: 'recorded.ruleId is null',
                    values: {},
                });
            } else {
                querys.push({
                    query: 'recorded.ruleId = :ruleId',
                    values: {
                        ruleId: option.ruleId,
                    },
                });
            }
        }

        // channel id
        if (typeof option.channelId !== 'undefined') {
            querys.push({
                query: 'recorded.channelId = :channelId',
                values: {
                    channelId: option.channelId,
                },
            });
        }

        // genre
        if (typeof option.genre !== 'undefined') {
            querys.push({
                query: '(genre1 = :genre or genre2 = :genre or genre3 = :genre)',
                values: {
                    genre: option.genre,
                },
            });
        }

        // tagId (advancedSearch 有効時は子孫タグの録画も含める)
        if (typeof option.tagId !== 'undefined') {
            let tagIds: number[] = [option.tagId];
            if (isFeatureEnabled(this.config.getConfig(), 'advancedSearch')) {
                const descendantIds = await this.recordedTagDB.getDescendantIds(option.tagId);
                tagIds = [option.tagId, ...descendantIds];
            }

            querys.push({
                query:
                    `exists (select 1 from ${RecordedKeywordSearch.TAG_RELATION_TABLE} tagFilter_rel` +
                    ' where tagFilter_rel.recordedId = recorded.id' +
                    ' and tagFilter_rel.recordedTagId in (:...tagFilterIds))',
                values: {
                    tagFilterIds: tagIds,
                },
            });
        }

        // keyword
        if (typeof option.keyword !== 'undefined') {
            const searchPlan = buildRecordedKeywordSearchPlan(
                option.keyword,
                this.op.getLikeStr(false),
                isFeatureEnabled(this.config.getConfig(), 'advancedSearch'),
            );
            querys.push(...searchPlan.conditions);
        }

        // オリジナルファイルだけを抽出する
        if (columnOption.isNeedVideoFiles === true && !!option.hasOriginalFile === true) {
            querys.push({
                query: 'videoFiles.type <> :type',
                values: {
                    type: 'encoded',
                },
            });
        }

        // where セット
        for (const q of querys) {
            queryBuilder = queryBuilder.andWhere(q.query, q.values);
        }

        // offset
        if (typeof option.offset !== 'undefined') {
            queryBuilder.skip(option.offset);
        }

        // limit
        if (typeof option.limit !== 'undefined') {
            queryBuilder.take(option.limit);
        }

        // order by (トル数順も DB で offset / limit より前に適用する)
        if (option.sortBy === 'toruCount') {
            queryBuilder = queryBuilder
                // JOIN + skip/take は TypeORM が distinctAlias で ID を再取得する。
                // 生の CASE 式を orderBy に渡すと「CASE WHEN recorded」全体を alias として
                // 解釈して失敗するため、計算列を選択し、その列 alias で順序付ける。
                .addSelect('CASE WHEN recorded.toruCount IS NULL THEN 1 ELSE 0 END', 'toruCountIsNull')
                .orderBy('toruCountIsNull', 'ASC')
                .addOrderBy('recorded.toruCount', 'DESC')
                .addOrderBy('recorded.startAt', 'DESC')
                .addOrderBy('recorded.id', 'DESC');
        } else {
            queryBuilder = queryBuilder.orderBy('recorded.startAt', option.isReverse ? 'ASC' : 'DESC');
        }

        // videoFiles
        if (columnOption.isNeedVideoFiles === true) {
            queryBuilder = queryBuilder.leftJoinAndSelect('recorded.videoFiles', 'videoFiles');
        }

        if (!!option.hasOriginalFile === false) {
            // thumbnails
            if (columnOption.isNeedThumbnails === true) {
                queryBuilder = queryBuilder.leftJoinAndSelect('recorded.thumbnails', 'thumbnails');
            }

            // dropLogFile
            if (columnOption.isNeedsDropLog === true) {
                queryBuilder = queryBuilder.leftJoinAndSelect('recorded.dropLogFile', 'dropLogFile');
            }

            // tags
            if (columnOption.isNeedTags === true) {
                queryBuilder = queryBuilder.leftJoinAndSelect('recorded.tags', 'tags');
            }

            return await this.promieRetry.run(() => {
                return queryBuilder.getManyAndCount();
            });
        } else {
            // option.hasOriginalFile が有効な場合は エンコード済みビデオを取得できないので id を指定して再取得する
            const [records, total] = await this.promieRetry.run(() => {
                return queryBuilder.getManyAndCount();
            });

            const recordedIds = records.map(r => {
                return r.id;
            });

            const result = await this.promieRetry.run(() => {
                return this.findIds(recordedIds, columnOption, option.isReverse);
            });

            if (option.sortBy === 'toruCount') {
                // hasOriginalFile uses a second fetch to exclude encoded files. Keep the
                // page's already sorted ID order after the relation fetch.
                const orderById = new Map(recordedIds.map((id, index) => [id, index]));
                result.sort(
                    (a, b) =>
                        (orderById.get(a.id) ?? Number.MAX_SAFE_INTEGER) -
                        (orderById.get(b.id) ?? Number.MAX_SAFE_INTEGER),
                );
            }

            return [result, total];
        }
    }

    /**
     * channelIdのリストを返す
     * @return Promise<apid.RecordedChannelListItem[]>
     */
    public async findChannelList(): Promise<apid.RecordedChannelListItem[]> {
        const connection = await this.op.getConnection();

        const queryBuilder = await connection
            .getRepository(Recorded)
            .createQueryBuilder('recorded')
            .select('count(*) as cnt, channelId')
            .groupBy('channelId');

        return await this.promieRetry.run(() => {
            return queryBuilder.getRawMany();
        });
    }

    /**
     * genreのリストを返す
     * @return Promise<apid.RecordedGenreListItem[]>
     */
    public async findGenreList(): Promise<apid.RecordedGenreListItem[]> {
        const connection = await this.op.getConnection();

        const queryBuilder = await connection
            .getRepository(Recorded)
            .createQueryBuilder('recorded')
            .select('count(*) as cnt, genre1 as genre')
            .where({ genre1: Not(IsNull()) })
            .groupBy('genre');

        return await this.promieRetry.run(() => {
            return queryBuilder.getRawMany();
        });
    }

    /**
     * 外部録画ファイル取り込み時の重複検出用に、指定した channelId + 時刻 (許容誤差付き) に一致する recorded を探す
     * @param channelId: apid.ChannelId
     * @param startAt: number 開始時刻 (UnixTime ms)
     * @param toleranceMs: number 許容する時刻差 (ms)
     * @return Promise<Recorded[]>
     */
    public async findDuplicateCandidates(
        channelId: apid.ChannelId,
        startAt: number,
        toleranceMs: number,
    ): Promise<Recorded[]> {
        const connection = await this.op.getConnection();

        const queryBuilder = connection
            .getRepository(Recorded)
            .createQueryBuilder('recorded')
            .where('recorded.channelId = :channelId', { channelId })
            .andWhere('recorded.startAt >= :from', { from: startAt - toleranceMs })
            .andWhere('recorded.startAt <= :to', { to: startAt + toleranceMs })
            .leftJoinAndSelect('recorded.videoFiles', 'videoFiles');

        return await this.promieRetry.run(() => {
            return queryBuilder.getMany();
        });
    }

    /**
     * 一番古い番組を返す
     * @return Promise<Recorded | null>
     */
    public async findOld(): Promise<Recorded | null> {
        const connection = await this.op.getConnection();

        const queryBuilder = connection
            .getRepository(Recorded)
            .createQueryBuilder('recorded')
            .where({
                isProtected: false,
            })
            .orderBy('recorded.startAt', 'ASC')
            .orderBy('recorded.id', 'ASC')
            .leftJoinAndSelect('recorded.videoFiles', 'videoFiles')
            .leftJoinAndSelect('recorded.thumbnails', 'thumbnails')
            .leftJoinAndSelect('recorded.dropLogFile', 'dropLogFile')
            .leftJoinAndSelect('recorded.tags', 'tags');
        const result = await this.promieRetry.run(() => {
            return queryBuilder.getOne();
        });

        return typeof result === 'undefined' ? null : result;
    }

    /**
     * 指定した reserveId の録画を返す
     * @param reserveId: apid.ReserveId
     * @return Promise<Recorded[]>
     */
    public async findReserveId(reserveId: apid.ReserveId): Promise<Recorded[]> {
        const connection = await this.op.getConnection();

        const queryBuilder = connection
            .getRepository(Recorded)
            .createQueryBuilder('recorded')
            .where({ reserveId: reserveId })
            .leftJoinAndSelect('recorded.videoFiles', 'videoFiles')
            .leftJoinAndSelect('recorded.thumbnails', 'thumbnails')
            .leftJoinAndSelect('recorded.dropLogFile', 'dropLogFile')
            .leftJoinAndSelect('recorded.tags', 'tags');

        return await this.promieRetry.run(() => {
            return queryBuilder.getMany();
        });
    }

    /** 指定番組 ID に紐づく録画をまとめて返す (ランキングの録画状態表示用)
     * @param programIds 番組 ID 一覧
     * @return Promise<Recorded[]>
     */
    public async findProgramIds(programIds: apid.ProgramId[]): Promise<Recorded[]> {
        const uniqueIds = [...new Set(programIds)];
        if (uniqueIds.length === 0) return [];
        const connection = await this.op.getConnection();
        const rows: Recorded[] = [];
        for (let i = 0; i < uniqueIds.length; i += 500) {
            const ids = uniqueIds.slice(i, i + 500);
            const batch = await this.promieRetry.run(() =>
                connection
                    .getRepository(Recorded)
                    .createQueryBuilder('recorded')
                    .select(['recorded.id', 'recorded.programId', 'recorded.isRecording', 'recorded.recordingStatus'])
                    .where('recorded.programId IN (:...programIds)', { programIds: ids })
                    .getMany(),
            );
            rows.push(...batch);
        }
        return rows;
    }

    /**
     * シリーズ化バックフィル用に録画を id 昇順でチャンク取得する (録画中のものは除く)
     * @param afterId: number
     * @param limit: number
     * @return Promise<SeriesBackfillCandidateRow[]>
     */
    public async findForSeriesBackfill(
        afterId: number,
        limit: number,
        filter: SeriesBackfillFilter = {},
    ): Promise<SeriesBackfillCandidateRow[]> {
        const connection = await this.op.getConnection();

        const queryBuilder = this.createSeriesBackfillQuery(connection, afterId, filter)
            .select(['recorded.id', 'recorded.name', 'recorded.channelId', 'recorded.startAt'])
            .orderBy('recorded.id', 'ASC')
            .limit(limit);

        const rows = await this.promieRetry.run(() => {
            return queryBuilder.getMany();
        });

        return rows.map(row => ({
            id: row.id,
            name: row.name,
            channelId: row.channelId,
            startAt: row.startAt,
        }));
    }

    /**
     * 自動メタデータ修復の候補を id 昇順でチャンク取得する (録画中のものは除く)。
     * シリーズ化バックフィルと同じクエリ (filter.repairIncompleteOnly) を使う
     * @param afterId: number
     * @param limit: number
     * @param filter: SeriesRepairFilter
     * @return Promise<SeriesRepairCandidateRow[]>
     */
    public async findForSeriesRepair(
        afterId: number,
        limit: number,
        filter: SeriesRepairFilter,
    ): Promise<SeriesRepairCandidateRow[]> {
        return await this.findForSeriesBackfill(afterId, limit, { ...filter, repairIncompleteOnly: true });
    }

    /**
     * 自動メタデータ修復の候補の件数を取得する (findForSeriesRepair と同じ条件)
     * @param afterId: number
     * @param filter: SeriesRepairFilter
     * @return Promise<number>
     */
    public async countForSeriesRepair(afterId: number, filter: SeriesRepairFilter): Promise<number> {
        return await this.countForSeriesBackfill(afterId, { ...filter, repairIncompleteOnly: true });
    }

    /**
     * 自動メタデータ修復の候補条件 (filter.repairIncompleteOnly) を、バックフィルのクエリビルダへ足す。
     * 判定は EXISTS / NOT IN のサブクエリで行い、結合で行が増えないようにする (N+1 を避ける)
     * @param queryBuilder: SelectQueryBuilder<Recorded> createSeriesBackfillQuery() が作ったクエリ
     * @param filter: SeriesBackfillFilter
     */
    private applySeriesRepairCondition(queryBuilder: SelectQueryBuilder<Recorded>, filter: SeriesBackfillFilter): void {
        // 不完全なリンク: 話数が無い / 話数番号が無い / 作品に TID があるのにサブタイトルか放送回が無い
        // (手動確定・手動紐付けは対象外。辞書の無い作品はサブタイトルも放送回も引けないため欠落扱いにしない)
        const incompleteLinkSub = (qb: SelectQueryBuilder<Recorded>): string =>
            qb
                .subQuery()
                .select('repairLink.recordedId')
                .from(RecordedSeriesLink, 'repairLink')
                .innerJoin(Series, 'repairSeries', 'repairSeries.id = repairLink.seriesId')
                .leftJoin(SeriesEpisode, 'repairEpisode', 'repairEpisode.id = repairLink.episodeId')
                .where('repairLink.manualLock = :repairManualLockFalse', { repairManualLockFalse: false })
                .andWhere('repairLink.matchMethod <> :repairManualMethod', { repairManualMethod: 'manual' })
                .andWhere(
                    '(repairLink.episodeId IS NULL OR repairEpisode.episodeNumber IS NULL OR ' +
                        '(repairSeries.syobocalTid IS NOT NULL AND (repairEpisode.title IS NULL OR repairLink.broadcastId IS NULL)))',
                )
                .getQuery();

        // 未確定キュー: まだリンクされておらず、再判定待ちとして保留されている録画
        const pendingUnlinkedSub = (qb: SelectQueryBuilder<Recorded>): string =>
            qb.subQuery().select('repairPending.recordedId').from(SeriesPendingMatch, 'repairPending').getQuery();
        const linkedSub = (qb: SelectQueryBuilder<Recorded>): string =>
            qb.subQuery().select('repairAnyLink.recordedId').from(RecordedSeriesLink, 'repairAnyLink').getQuery();

        queryBuilder.andWhere(
            new Brackets(qb => {
                qb.where(`recorded.id IN ${incompleteLinkSub(queryBuilder)}`).orWhere(
                    new Brackets(inner => {
                        inner
                            .where(`recorded.id NOT IN ${linkedSub(queryBuilder)}`)
                            .andWhere(`recorded.id IN ${pendingUnlinkedSub(queryBuilder)}`);
                    }),
                );
            }),
        );

        // 修復状態による除外: 'excluded' (対象外) は常に除く。再試行待ち・判定不能は期限 (nextAttemptAt) まで除く
        const excludedSub = (qb: SelectQueryBuilder<Recorded>): string =>
            qb
                .subQuery()
                .select('repairState.recordedId')
                .from(SeriesRepairRecord, 'repairState')
                .where('repairState.state = :repairExcludedState', { repairExcludedState: 'excluded' })
                .getQuery();
        const backoffSub = (qb: SelectQueryBuilder<Recorded>): string =>
            qb
                .subQuery()
                .select('backoffState.recordedId')
                .from(SeriesRepairRecord, 'backoffState')
                .where('backoffState.state IN (:...repairBackoffStates)', {
                    repairBackoffStates: ['transient-failed', 'no-data'],
                })
                .andWhere('backoffState.nextAttemptAt > :repairNow', { repairNow: filter.now ?? Date.now() })
                .getQuery();
        queryBuilder.andWhere(`recorded.id NOT IN ${excludedSub(queryBuilder)}`);
        if (filter.ignoreBackoff !== true) {
            queryBuilder.andWhere(`recorded.id NOT IN ${backoffSub(queryBuilder)}`);
        }
    }

    /**
     * シリーズ化バックフィルの残件数を取得する
     * @param afterId: number
     * @param filter: SeriesBackfillFilter
     * @return Promise<number>
     */
    public async countForSeriesBackfill(afterId: number, filter: SeriesBackfillFilter = {}): Promise<number> {
        const connection = await this.op.getConnection();
        const queryBuilder = this.createSeriesBackfillQuery(connection, afterId, filter);

        return await this.promieRetry.run(() => {
            return queryBuilder.getCount();
        });
    }

    /**
     * 直近 (id 降順) の録画 count 件のうち最も小さい id を返す
     * @param count: number
     * @return Promise<number> 対象が無い場合は 0
     */
    public async findSeriesBackfillFloorId(count: number): Promise<number> {
        if (count <= 0) {
            return 0;
        }

        const connection = await this.op.getConnection();
        const queryBuilder = connection
            .getRepository(Recorded)
            .createQueryBuilder('recorded')
            .select(['recorded.id'])
            .where('recorded.isRecording = :isRecording', { isRecording: false })
            .orderBy('recorded.id', 'DESC')
            .limit(count);

        const rows = await this.promieRetry.run(() => {
            return queryBuilder.getMany();
        });

        return rows.length === 0 ? 0 : rows[rows.length - 1].id;
    }

    /**
     * DLNA 公開対象の VideoFile を startAt 降順 (同時刻は id 降順) で取得する
     * @param filter: DlnaVideoFileFilter
     * @param offset: number
     * @param limit: number
     * @return Promise<DlnaVideoFileRow[]>
     */
    public async findDlnaVideoFilePage(
        filter: DlnaVideoFileFilter,
        offset: number,
        limit: number,
    ): Promise<DlnaVideoFileRow[]> {
        if (limit <= 0) {
            return [];
        }
        const connection = await this.op.getConnection();
        const queryBuilder = this.createDlnaVideoFileQuery(connection, filter)
            .orderBy('recorded.startAt', 'DESC')
            .addOrderBy('videoFile.id', 'DESC')
            .offset(offset)
            .limit(limit);

        const rows = await this.promieRetry.run(() => {
            return queryBuilder.getMany();
        });

        return await this.toDlnaVideoFileRows(connection, rows);
    }

    /**
     * DLNA 公開対象の VideoFile 件数
     * @param filter: DlnaVideoFileFilter
     * @return Promise<number>
     */
    public async countDlnaVideoFiles(filter: DlnaVideoFileFilter): Promise<number> {
        const connection = await this.op.getConnection();
        const queryBuilder = this.createDlnaVideoFileQuery(connection, filter);

        return await this.promieRetry.run(() => {
            return queryBuilder.getCount();
        });
    }

    /**
     * DLNA 公開対象の VideoFile を 1 件引く
     * @param videoFileId: number
     * @return Promise<DlnaVideoFileRow | null>
     */
    public async findDlnaVideoFile(videoFileId: number): Promise<DlnaVideoFileRow | null> {
        const connection = await this.op.getConnection();
        const queryBuilder = this.createDlnaVideoFileQuery(connection, {}).andWhere('videoFile.id = :videoFileId', {
            videoFileId,
        });

        const rows = await this.promieRetry.run(() => {
            return queryBuilder.getMany();
        });
        const result = await this.toDlnaVideoFileRows(connection, rows);

        return result.length === 0 ? null : result[0];
    }

    /**
     * DLNA のシリーズ別フォルダを取得する (タイトル昇順、同名は seriesId 昇順)
     * @param offset: number
     * @param limit: number
     * @return Promise<DlnaSeriesFolderRow[]>
     */
    public async findDlnaSeriesFolderPage(offset: number, limit: number): Promise<DlnaSeriesFolderRow[]> {
        if (limit <= 0) {
            return [];
        }
        const connection = await this.op.getConnection();
        const queryBuilder = this.createDlnaSeriesFolderQuery(connection)
            .select('link.seriesId', 'seriesId')
            .addSelect('series.title', 'title')
            .addSelect('COUNT(DISTINCT link.recordedId)', 'count')
            .groupBy('link.seriesId')
            .addGroupBy('series.title')
            .orderBy('series.title', 'ASC')
            .addOrderBy('link.seriesId', 'ASC')
            .offset(offset)
            .limit(limit);

        const rows = await this.promieRetry.run(() => {
            return queryBuilder.getRawMany<{ seriesId: number; title: string; count: number | string }>();
        });

        return rows.map(row => ({
            seriesId: Number(row.seriesId),
            title: row.title,
            count: Number(row.count),
        }));
    }

    /**
     * DLNA のシリーズ別フォルダの件数
     * @return Promise<number>
     */
    public async countDlnaSeriesFolders(): Promise<number> {
        const connection = await this.op.getConnection();
        const queryBuilder = this.createDlnaSeriesFolderQuery(connection).select(
            'COUNT(DISTINCT link.seriesId)',
            'count',
        );

        const row = await this.promieRetry.run(() => {
            return queryBuilder.getRawOne<{ count: number | string }>();
        });

        return Number(row?.count ?? 0);
    }

    /**
     * 公開対象の録画があるシリーズのタイトルを取得する
     * @param seriesId: number
     * @return Promise<string | null>
     */
    public async findDlnaSeriesFolderTitle(seriesId: number): Promise<string | null> {
        const connection = await this.op.getConnection();
        const queryBuilder = this.createDlnaSeriesFolderQuery(connection)
            .select('series.title', 'title')
            .andWhere('link.seriesId = :seriesId', { seriesId })
            .groupBy('series.title')
            .limit(1);

        const row = await this.promieRetry.run(() => {
            return queryBuilder.getRawOne<{ title: string }>();
        });

        return row === undefined ? null : row.title;
    }

    /**
     * DLNA の局別フォルダを取得する (放送局 ID 昇順)
     * @param offset: number
     * @param limit: number
     * @return Promise<DlnaChannelFolderRow[]>
     */
    public async findDlnaChannelFolderPage(offset: number, limit: number): Promise<DlnaChannelFolderRow[]> {
        if (limit <= 0) {
            return [];
        }
        const connection = await this.op.getConnection();
        const queryBuilder = this.createDlnaChannelFolderQuery(connection)
            .select('recorded.channelId', 'channelId')
            .addSelect('MAX(recorded.channelName)', 'name')
            .addSelect('COUNT(recorded.id)', 'count')
            .groupBy('recorded.channelId')
            .orderBy('recorded.channelId', 'ASC')
            .offset(offset)
            .limit(limit);

        const rows = await this.promieRetry.run(() => {
            return queryBuilder.getRawMany<{
                channelId: number | string;
                name: string | null;
                count: number | string;
            }>();
        });

        return rows.map(row => ({
            channelId: Number(row.channelId),
            name: row.name ?? null,
            count: Number(row.count),
        }));
    }

    /**
     * DLNA の局別フォルダの件数
     * @return Promise<number>
     */
    public async countDlnaChannelFolders(): Promise<number> {
        const connection = await this.op.getConnection();
        const queryBuilder = this.createDlnaChannelFolderQuery(connection).select(
            'COUNT(DISTINCT recorded.channelId)',
            'count',
        );

        const row = await this.promieRetry.run(() => {
            return queryBuilder.getRawOne<{ count: number | string }>();
        });

        return Number(row?.count ?? 0);
    }

    /**
     * 公開対象の録画がある放送局の名前を取得する (対象外は undefined)
     * @param channelId: number
     * @return Promise<string | null | undefined>
     */
    public async findDlnaChannelFolderName(channelId: number): Promise<string | null | undefined> {
        const connection = await this.op.getConnection();
        const queryBuilder = this.createDlnaChannelFolderQuery(connection)
            .select('MAX(recorded.channelName)', 'name')
            .addSelect('COUNT(recorded.id)', 'count')
            .andWhere('recorded.channelId = :channelId', { channelId });

        const row = await this.promieRetry.run(() => {
            return queryBuilder.getRawOne<{ name: string | null; count: number | string }>();
        });

        if (row === undefined || Number(row.count) === 0) {
            return undefined;
        }

        return row.name ?? null;
    }

    /**
     * DLNA の録画に紐付くサムネイルを 1 件引く (対象の録画に属するものだけ)
     * @param thumbnailId: number
     * @return Promise<DlnaThumbnailRow | null>
     */
    public async findDlnaThumbnail(thumbnailId: number): Promise<DlnaThumbnailRow | null> {
        const connection = await this.op.getConnection();
        const thumbnail = await this.promieRetry.run(() => {
            return connection.getRepository(Thumbnail).findOne({ where: { id: thumbnailId } });
        });
        if (thumbnail === null || thumbnail === undefined) {
            return null;
        }

        const recorded = await this.promieRetry.run(() => {
            return this.createDlnaEligibleRecordedQuery(connection, 'recorded')
                .andWhere('recorded.id = :recordedId', { recordedId: thumbnail.recordedId })
                .getCount();
        });
        if (recorded === 0) {
            return null;
        }

        return { filePath: thumbnail.filePath, format: thumbnail.format };
    }

    /**
     * DLNA 公開対象の録画 (録画完了・録画中でない) の条件を付けたクエリビルダ
     * @param connection: DataSource
     * @param alias: string
     * @return SelectQueryBuilder<Recorded>
     */
    private createDlnaEligibleRecordedQuery(connection: DataSource, alias: string): SelectQueryBuilder<Recorded> {
        const q = connection
            .getRepository(Recorded)
            .createQueryBuilder(alias)
            .where(`${alias}.isRecording = :dlnaIsRecording`, { dlnaIsRecording: false })
            .andWhere(`(${alias}.recordingStatus IS NULL OR ${alias}.recordingStatus IN (:...dlnaStatuses))`, {
                dlnaStatuses: RecordedDB.DLNA_PUBLISHABLE_STATUSES,
            });
        return q.andWhereExists(
            connection
                .createQueryBuilder()
                .select('1')
                .from(VideoFile, 'localFile')
                .where('localFile.recordedId = ' + alias + '.id')
                .andWhere('localFile.isExternalFile = :dlnaExternal', { dlnaExternal: false }),
        );
    }

    /**
     * DLNA の VideoFile 一覧用クエリビルダ (録画と VideoFile を結合し、対象だけに絞る)
     * @param connection: DataSource
     * @param filter: DlnaVideoFileFilter
     * @return SelectQueryBuilder<VideoFile>
     */
    private createDlnaVideoFileQuery(
        connection: DataSource,
        filter: DlnaVideoFileFilter,
    ): SelectQueryBuilder<VideoFile> {
        const queryBuilder = connection
            .getRepository(VideoFile)
            .createQueryBuilder('videoFile')
            .innerJoinAndSelect('videoFile.recorded', 'recorded')
            .where('videoFile.isExternalFile = :dlnaExternal', { dlnaExternal: false })
            .andWhere('recorded.isRecording = :dlnaIsRecording', { dlnaIsRecording: false })
            .andWhere('(recorded.recordingStatus IS NULL OR recorded.recordingStatus IN (:...dlnaStatuses))', {
                dlnaStatuses: RecordedDB.DLNA_PUBLISHABLE_STATUSES,
            });

        if (typeof filter.channelId === 'number') {
            queryBuilder.andWhere('recorded.channelId = :dlnaChannelId', { dlnaChannelId: filter.channelId });
        }

        if (typeof filter.seriesId === 'number') {
            queryBuilder.andWhere(qb => {
                const sub = qb
                    .subQuery()
                    .select('1')
                    .from(RecordedSeriesLink, 'dlnaLink')
                    .where('dlnaLink.recordedId = recorded.id')
                    .andWhere('dlnaLink.seriesId = :dlnaSeriesId')
                    .getQuery();
                return `EXISTS ${sub}`;
            });
            queryBuilder.setParameter('dlnaSeriesId', filter.seriesId);
        }

        return queryBuilder;
    }

    /**
     * 録画に紐付くサムネイルを付けて DlnaVideoFileRow へ変換する (ポスターを優先)
     * @param connection: DataSource
     * @param videoFiles: VideoFile[]
     * @return Promise<DlnaVideoFileRow[]>
     */
    private async toDlnaVideoFileRows(connection: DataSource, videoFiles: VideoFile[]): Promise<DlnaVideoFileRow[]> {
        if (videoFiles.length === 0) {
            return [];
        }
        const recordedIds = [...new Set(videoFiles.map(item => item.recordedId))];
        const thumbnails = await this.promieRetry.run(() => {
            return connection
                .getRepository(Thumbnail)
                .createQueryBuilder('thumbnail')
                .where('thumbnail.recordedId IN (:...dlnaRecordedIds)', { dlnaRecordedIds: recordedIds })
                .orderBy('thumbnail.id', 'DESC')
                .getMany();
        });
        // 新しい順に見て、poster を優先する (同じ種別なら最初に見た = 最新の id)
        const best = new Map<number, { id: number; isPoster: boolean }>();
        for (const thumbnail of thumbnails) {
            const isPoster = thumbnail.variant === 'poster';
            const current = best.get(thumbnail.recordedId);
            if (current === undefined || (isPoster && current.isPoster === false)) {
                best.set(thumbnail.recordedId, { id: thumbnail.id, isPoster });
            }
        }

        return videoFiles.map(item => ({
            videoFileId: item.id,
            parentDirectoryName: item.parentDirectoryName,
            filePath: item.filePath,
            size: Number(item.size),
            videoCodec: item.videoCodec,
            width: item.width,
            height: item.height,
            recordedId: item.recordedId,
            name: item.recorded?.name ?? '',
            startAt: Number(item.recorded?.startAt ?? 0),
            durationMs: Number(item.recorded?.duration ?? 0),
            channelId: Number(item.recorded?.channelId ?? 0),
            channelName: item.recorded?.channelName ?? null,
            description: item.recorded?.description ?? null,
            extended: item.recorded?.extended ?? null,
            genre1: item.recorded?.genre1 ?? null,
            thumbnailId: best.get(item.recordedId)?.id ?? null,
        }));
    }

    /**
     * DLNA のシリーズ別フォルダ用クエリビルダ (公開対象の録画にリンクされたシリーズだけ)
     * @param connection: DataSource
     * @return SelectQueryBuilder<RecordedSeriesLink>
     */
    private createDlnaSeriesFolderQuery(connection: DataSource): SelectQueryBuilder<RecordedSeriesLink> {
        return connection
            .getRepository(RecordedSeriesLink)
            .createQueryBuilder('link')
            .innerJoin(Recorded, 'recorded', 'recorded.id = link.recordedId')
            .innerJoin(Series, 'series', 'series.id = link.seriesId')
            .whereExists(
                connection
                    .createQueryBuilder()
                    .select('1')
                    .from(VideoFile, 'localFile')
                    .where('localFile.recordedId = recorded.id')
                    .andWhere('localFile.isExternalFile = :dlnaExternal', { dlnaExternal: false }),
            )
            .andWhere('recorded.isRecording = :dlnaIsRecording', { dlnaIsRecording: false })
            .andWhere('(recorded.recordingStatus IS NULL OR recorded.recordingStatus IN (:...dlnaStatuses))', {
                dlnaStatuses: RecordedDB.DLNA_PUBLISHABLE_STATUSES,
            });
    }

    /**
     * DLNA の局別フォルダ用クエリビルダ (公開対象の録画だけ)
     * @param connection: DataSource
     * @return SelectQueryBuilder<Recorded>
     */
    private createDlnaChannelFolderQuery(connection: DataSource): SelectQueryBuilder<Recorded> {
        return this.createDlnaEligibleRecordedQuery(connection, 'recorded');
    }

    /**
     * シリーズ化バックフィルの対象を絞り込んだクエリビルダを作る
     * @param connection: DataSource
     * @param afterId: number
     * @param filter: SeriesBackfillFilter
     * @return SelectQueryBuilder<Recorded>
     */
    private createSeriesBackfillQuery(
        connection: DataSource,
        afterId: number,
        filter: SeriesBackfillFilter,
    ): SelectQueryBuilder<Recorded> {
        const queryBuilder = connection
            .getRepository(Recorded)
            .createQueryBuilder('recorded')
            .where('recorded.id > :afterId', { afterId })
            .andWhere('recorded.isRecording = :isRecording', { isRecording: false });

        if (typeof filter.minId === 'number' && filter.minId > 0) {
            queryBuilder.andWhere('recorded.id >= :minId', { minId: filter.minId });
        }

        if (Array.isArray(filter.seriesIds)) {
            if (filter.seriesIds.length === 0) {
                // 対象シリーズが 1 件も無い = 対象の録画も無い (空の IN 句は SQL エラーになるため明示的に潰す)
                queryBuilder.andWhere('1 = 0');
            } else {
                // 指定シリーズにリンク済みの録画だけに絞る (シリーズ単位の再解析)
                queryBuilder.andWhere(
                    qb => {
                        const sub = qb
                            .subQuery()
                            .select('link.recordedId')
                            .from(RecordedSeriesLink, 'link')
                            .where('link.seriesId IN (:...seriesIds)')
                            .getQuery();

                        return `recorded.id IN ${sub}`;
                    },
                    { seriesIds: filter.seriesIds },
                );
            }
        }

        if (filter.onlyUnlinked === true) {
            // まだシリーズへリンクされていない録画だけに絞る (DB 側で弾くことで走査自体を減らす)
            queryBuilder.andWhere(qb => {
                const sub = qb.subQuery().select('link.recordedId').from(RecordedSeriesLink, 'link').getQuery();

                return `recorded.id NOT IN ${sub}`;
            });
        }

        if (filter.pendingOnly === true) {
            queryBuilder
                .andWhere(qb => {
                    const sub = qb
                        .subQuery()
                        .select('pending.recordedId')
                        .from(SeriesPendingMatch, 'pending')
                        .where('pending.reason = :pendingReason')
                        .getQuery();
                    return `recorded.id IN ${sub}`;
                })
                .setParameter('pendingReason', 'source-unavailable');
        }

        if (filter.repairIncompleteOnly === true) {
            this.applySeriesRepairCondition(queryBuilder, filter);
        }

        return queryBuilder;
    }
}
