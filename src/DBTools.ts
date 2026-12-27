import * as fs from 'fs';
import { inspect } from 'node:util';
import minimist from 'minimist';
import 'reflect-metadata';
import { install } from 'source-map-support';
import Capture from './db/entities/Capture';
import DropLogFile from './db/entities/DropLogFile';
import EpisodeWatchState from './db/entities/EpisodeWatchState';
import ExternalSeriesLink from './db/entities/ExternalSeriesLink';
import AnnictWatchSync from './db/entities/AnnictWatchSync';
import MediaTransferJob from './db/entities/MediaTransferJob';
import ProgramSeriesLink from './db/entities/ProgramSeriesLink';
import Recorded from './db/entities/Recorded';
import RecordedHistory from './db/entities/RecordedHistory';
import RecordedTag from './db/entities/RecordedTag';
import RecordingSession from './db/entities/RecordingSession';
import Reserve from './db/entities/Reserve';
import RecordedSeriesLink from './db/entities/RecordedSeriesLink';
import Series from './db/entities/Series';
import SeriesAlias from './db/entities/SeriesAlias';
import SeriesBroadcast from './db/entities/SeriesBroadcast';
import SeriesChangeHistory from './db/entities/SeriesChangeHistory';
import SeriesEpisode from './db/entities/SeriesEpisode';
import SeriesPendingMatch from './db/entities/SeriesPendingMatch';
import SeriesRepairRecord from './db/entities/SeriesRepairRecord';
import SeriesReservationHint from './db/entities/SeriesReservationHint';
import Thumbnail from './db/entities/Thumbnail';
import VideoFile from './db/entities/VideoFile';
import VideoFileTsInfo from './db/entities/VideoFileTsInfo';
import VideoQualityInspectionRecord from './db/entities/VideoQualityInspection';
import WatchHistory from './db/entities/WatchHistory';
import IDBOperator from './model/db/IDBOperator';
import IDropLogFileDB from './model/db/IDropLogFileDB';
import IRecordedDB from './model/db/IRecordedDB';
import IRecordedHistoryDB from './model/db/IRecordedHistoryDB';
import IRecordedTagDB from './model/db/IRecordedTagDB';
import IReserveDB from './model/db/IReserveDB';
import IRuleDB, { RuleWithCnt } from './model/db/IRuleDB';
import ISeriesBroadcastDB from './model/db/ISeriesBroadcastDB';
import ISeriesDB from './model/db/ISeriesDB';
import IThumbnailDB from './model/db/IThumbnailDB';
import IVideoFileDB from './model/db/IVideoFileDB';
import {
    assertNoUnbackedRestoreDependencies,
    readBackupSnapshot,
    validateBackupDocument,
    writeFileAtomically,
} from './DBRestoreUtil';
import ILogger from './model/ILogger';
import ILoggerModel from './model/ILoggerModel';
import container from './model/ModelContainer';
import * as containerSetter from './model/ModelContainerSetter';
import type { EntityManager, EntityTarget, ObjectLiteral, QueryRunner } from 'typeorm';
import { IsNull } from 'typeorm';
import { syncIdentitySequences } from './db/PostgresSchema';
install();

containerSetter.set(container);

interface BackupData {
    ruleItems: RuleWithCnt[];
    reserveItems: Reserve[];
    recordedItems: Recorded[];
    thumbnailItems: Thumbnail[];
    videoFileItems: VideoFile[];
    dropLogFileItems: DropLogFile[];
    recordedHistoryItems: RecordedHistory[];
    recordedTagItems: RecordedTag[];
    watchHistoryItems?: WatchHistory[];
    seriesItems?: Series[];
    seriesEpisodeItems?: SeriesEpisode[];
    seriesBroadcastItems?: SeriesBroadcast[];
    recordedSeriesLinkItems?: RecordedSeriesLink[];
    seriesAliasItems?: SeriesAlias[];
    seriesPendingMatchItems?: SeriesPendingMatch[];
    seriesChangeHistoryItems?: SeriesChangeHistory[];
    videoFileTsInfoItems?: VideoFileTsInfo[];
    recordedTagRelationItems?: RecordedTagRelationItem[];
}

interface RecordedTagRelationItem {
    recordedId: number;
    recordedTagId: number;
}

class DBTools {
    private filePath: string;
    private mode: 'backup' | 'restore';

    private log: ILogger;
    private dbOperator: IDBOperator;
    private dropLogFileDB: IDropLogFileDB;
    private recordedDB: IRecordedDB;
    private recordedHistoryDB: IRecordedHistoryDB;
    private recordedTagDB: IRecordedTagDB;
    private reserveDB: IReserveDB;
    private ruleDB: IRuleDB;
    private thumbnailDB: IThumbnailDB;
    private videoFileDB: IVideoFileDB;
    private seriesDB: ISeriesDB;
    private seriesBroadcastDB: ISeriesBroadcastDB;

    constructor() {
        // 引数チェック
        const args = minimist(process.argv.slice(2), {
            alias: {
                m: 'mode',
                o: 'output',
            },
            string: ['output', 'mode'],
        });

        if (
            typeof args.output === 'undefined' ||
            args.output === '' ||
            typeof args.mode === 'undefined' ||
            args.mode === ''
        ) {
            console.error('引数が足りません');
            process.exit(1);
        }

        if (args.mode !== 'backup' && args.mode !== 'restore') {
            console.error('mode の指定が間違っています');
            process.exit(1);
        }

        this.filePath = args.output;
        this.mode = args.mode;

        const logger = container.get<ILoggerModel>('ILoggerModel');
        logger.initialize();
        this.log = logger.getLogger();
        this.dbOperator = container.get<IDBOperator>('IDBOperator');
        this.dropLogFileDB = container.get<IDropLogFileDB>('IDropLogFileDB');
        this.recordedDB = container.get<IRecordedDB>('IRecordedDB');
        this.recordedHistoryDB = container.get<IRecordedHistoryDB>('IRecordedHistoryDB');
        this.recordedTagDB = container.get<IRecordedTagDB>('IRecordedTagDB');
        this.reserveDB = container.get<IReserveDB>('IReserveDB');
        this.ruleDB = container.get<IRuleDB>('IRuleDB');
        this.thumbnailDB = container.get<IThumbnailDB>('IThumbnailDB');
        this.videoFileDB = container.get<IVideoFileDB>('IVideoFileDB');
        this.seriesDB = container.get<ISeriesDB>('ISeriesDB');
        this.seriesBroadcastDB = container.get<ISeriesBroadcastDB>('ISeriesBroadcastDB');
    }

    /**
     * run
     */
    public async run(): Promise<void> {
        this.log.system.info('--- run ---');
        try {
            if (this.mode === 'backup') {
                await this.backup();
            } else {
                await this.restore();
            }
        } finally {
            await this.dbOperator.closeConnection();
        }
        this.log.system.info('--- finish ---');
    }

    /**
     * backup
     */
    private async backup(): Promise<void> {
        this.log.system.info('--- start backup ---');

        const source = await this.dbOperator.getConnection();
        const backup = await readBackupSnapshot(source, manager => this.collectBackupData(manager));
        writeFileAtomically(this.filePath, JSON.stringify(backup));
    }

    /** 同じスナップショットから読み、従来の JSON バックアップ形式で返す。 */
    private async collectBackupData(manager: EntityManager): Promise<BackupData> {
        const [ruleItems] = await this.ruleDB.findAll({}, true, manager);
        return {
            ruleItems: ruleItems as RuleWithCnt[],
            reserveItems: await manager.find(Reserve),
            recordedItems: await manager.find(Recorded),
            thumbnailItems: await manager.find(Thumbnail),
            videoFileItems: await manager.find(VideoFile),
            dropLogFileItems: await manager.find(DropLogFile),
            recordedHistoryItems: await manager.find(RecordedHistory),
            recordedTagItems: await manager.find(RecordedTag),
            watchHistoryItems: await manager.find(WatchHistory, { where: { userId: IsNull() } }),
            seriesItems: await manager.find(Series),
            seriesEpisodeItems: await manager.find(SeriesEpisode),
            seriesBroadcastItems: await manager.find(SeriesBroadcast),
            recordedSeriesLinkItems: await manager.find(RecordedSeriesLink),
            seriesAliasItems: await manager.find(SeriesAlias),
            seriesPendingMatchItems: await manager.find(SeriesPendingMatch),
            seriesChangeHistoryItems: await manager.find(SeriesChangeHistory),
            videoFileTsInfoItems: await manager.find(VideoFileTsInfo),
            recordedTagRelationItems: await this.findRecordedTagRelations(manager),
        };
    }

    /**
     * restore
     */
    private async restore(): Promise<void> {
        this.log.system.info('--- start restore ---');

        // read backup
        this.log.system.info('--- read backup file ---');
        let backup: BackupData;
        try {
            backup = validateBackupDocument(
                JSON.parse(fs.readFileSync(this.filePath, 'utf-8')),
            ) as unknown as BackupData;
        } catch (error) {
            throw new Error(`unable to read or validate backup file: ${this.filePath}`, { cause: error });
        }

        // 各 DB restore は外側で開始した同じ QueryRunner を使うため、全テーブルが1つの transaction に含まれる。
        // バックアップに無い行を持つ既存テーブルは、ID の誤参照や CASCADE 消失を避けるため開始前に拒否する。
        const connection = await this.dbOperator.getConnection();
        const queryRunner = connection.createQueryRunner();
        try {
            await queryRunner.startTransaction();
            await this.assertNoUnbackedDependencies(queryRunner, backup);
            await this.applyBackup(backup, queryRunner);
            await syncIdentitySequences(queryRunner);
            await queryRunner.commitTransaction();
        } catch (error) {
            try {
                if (queryRunner.isTransactionActive) await queryRunner.rollbackTransaction();
            } catch (rollbackError) {
                const combined = new Error('database restore and rollback failed', { cause: error });
                Object.assign(combined, { rollbackError });
                throw combined;
            }
            throw new Error('database restore failed; transaction rollback was attempted', { cause: error });
        } finally {
            await queryRunner.release();
        }
    }

    /** バックアップデータを共通トランザクション内で各 DB に適用する。 */
    private async applyBackup(backup: BackupData, queryRunner: QueryRunner): Promise<void> {
        this.log.system.info('--- restore ---');
        this.log.system.info('rule');
        await this.ruleDB.restore(backup.ruleItems, queryRunner);

        this.log.system.info('reserve');
        await this.reserveDB.restore(backup.reserveItems, queryRunner);

        this.log.system.info('drop log file');
        await this.dropLogFileDB.restore(backup.dropLogFileItems, queryRunner);

        this.log.system.info('recorded');
        await this.recordedDB.restore(backup.recordedItems, queryRunner);

        this.log.system.info('thumbnail file');
        await this.thumbnailDB.restore(backup.thumbnailItems, queryRunner);

        this.log.system.info('video file');
        await this.videoFileDB.restore(backup.videoFileItems, queryRunner);

        this.log.system.info('recorded history');
        await this.recordedHistoryDB.restore(backup.recordedHistoryItems, queryRunner);

        this.log.system.info('recorded tag');
        await this.recordedTagDB.restore(backup.recordedTagItems, queryRunner);

        // 旧バックアップ (シリーズ管理導入前) との互換のため未定義時は空配列扱いにする
        this.log.system.info('series');
        await this.seriesDB.restoreSeries(backup.seriesItems ?? [], queryRunner);
        await this.seriesDB.restoreEpisodes(backup.seriesEpisodeItems ?? [], queryRunner);
        // 放送回は録画の紐付け (recordedSeriesLinkItems) より先に戻す。旧バックアップには無いので空配列扱い
        await this.seriesBroadcastDB.restore(backup.seriesBroadcastItems ?? [], queryRunner);
        await this.seriesDB.restoreLinks(backup.recordedSeriesLinkItems ?? [], queryRunner);
        await this.seriesDB.restoreAliases(backup.seriesAliasItems ?? [], queryRunner);
        await this.seriesDB.restorePendingMatches(backup.seriesPendingMatchItems ?? [], queryRunner);
        await this.seriesDB.restoreHistories(backup.seriesChangeHistoryItems ?? [], queryRunner);

        if (backup.watchHistoryItems !== undefined) {
            await queryRunner.manager.delete(WatchHistory, { userId: IsNull() });
            for (const item of backup.watchHistoryItems) await queryRunner.manager.insert(WatchHistory, item);
        }

        if (backup.videoFileTsInfoItems !== undefined) {
            await queryRunner.manager.createQueryBuilder().delete().from(VideoFileTsInfo).execute();
            for (const item of backup.videoFileTsInfoItems) await queryRunner.manager.insert(VideoFileTsInfo, item);
        }

        if (backup.recordedTagRelationItems !== undefined) {
            const relation = queryRunner.connection
                .getMetadata(Recorded)
                .relations.find(item => item.propertyName === 'tags');
            if (relation?.junctionEntityMetadata === undefined)
                throw new Error('Recorded tag relation metadata is unavailable');
            const [recordedColumn] = relation.junctionEntityMetadata.ownerColumns;
            const [tagColumn] = relation.junctionEntityMetadata.inverseColumns;
            await queryRunner.manager
                .createQueryBuilder()
                .delete()
                .from(relation.junctionEntityMetadata.tablePath)
                .execute();
            for (const item of backup.recordedTagRelationItems) {
                await queryRunner.manager
                    .createQueryBuilder()
                    .insert()
                    .into(relation.junctionEntityMetadata.tablePath)
                    .values({
                        [recordedColumn.databaseName]: item.recordedId,
                        [tagColumn.databaseName]: item.recordedTagId,
                    })
                    .execute();
            }
        }
    }

    private async findRecordedTagRelations(manager: EntityManager): Promise<RecordedTagRelationItem[]> {
        const connection = manager.connection;
        const relation = connection.getMetadata(Recorded).relations.find(item => item.propertyName === 'tags');
        if (relation?.junctionEntityMetadata === undefined)
            throw new Error('Recorded tag relation metadata is unavailable');
        const [recordedColumn] = relation.junctionEntityMetadata.ownerColumns;
        const [tagColumn] = relation.junctionEntityMetadata.inverseColumns;
        const driver = connection.driver;
        // PostgreSQL は引用符の無い別名を小文字にするので、FROM の別名と同じく引用する
        const link = driver.escape('tagLink');
        return manager
            .createQueryBuilder()
            .select(`${link}.${driver.escape(recordedColumn.databaseName)}`, 'recordedId')
            .addSelect(`${link}.${driver.escape(tagColumn.databaseName)}`, 'recordedTagId')
            .from(relation.junctionEntityMetadata.tablePath, 'tagLink')
            .getRawMany<RecordedTagRelationItem>();
    }

    private async countRecordedTagRelations(manager: EntityManager): Promise<number> {
        const connection = manager.connection;
        const relation = connection.getMetadata(Recorded).relations.find(item => item.propertyName === 'tags');
        if (relation?.junctionEntityMetadata === undefined)
            throw new Error('Recorded tag relation metadata is unavailable');
        const result = await manager
            .createQueryBuilder()
            .select('COUNT(*)', 'count')
            .from(relation.junctionEntityMetadata.tablePath, 'tagLink')
            .getRawOne<{ count: string | number }>();
        return Number(result?.count ?? 0);
    }

    private async assertNoUnbackedDependencies(queryRunner: QueryRunner, backup: BackupData): Promise<void> {
        const counts: Array<[string, number]> = [];
        const manager = queryRunner.manager;
        const countAll = async (name: string, entity: EntityTarget<ObjectLiteral>): Promise<void> => {
            const count = await manager.getRepository(entity).count();
            if (count > 0) counts.push([name, count]);
        };

        if (backup.recordedTagRelationItems === undefined) {
            const relationCount = await this.countRecordedTagRelations(manager);
            if (relationCount > 0) counts.push(['recorded_tags_recorded_tag', relationCount]);
        }
        if (backup.videoFileTsInfoItems === undefined) {
            await countAll('video_file_ts_info', VideoFileTsInfo);
        }

        const optionalSeriesTables: Array<[keyof BackupData, EntityTarget<ObjectLiteral>]> = [
            ['seriesItems', Series],
            ['seriesEpisodeItems', SeriesEpisode],
            ['seriesBroadcastItems', SeriesBroadcast],
            ['recordedSeriesLinkItems', RecordedSeriesLink],
            ['seriesAliasItems', SeriesAlias],
            ['seriesPendingMatchItems', SeriesPendingMatch],
            ['seriesChangeHistoryItems', SeriesChangeHistory],
        ];
        for (const [key, entity] of optionalSeriesTables) {
            if (backup[key] === undefined) await countAll(manager.connection.getMetadata(entity).tableName, entity);
        }

        await countAll('external_series_link', ExternalSeriesLink);
        await countAll('program_series_link', ProgramSeriesLink);
        if (backup.watchHistoryItems === undefined) {
            await countAll('watch_history', WatchHistory);
        } else {
            const userHistoryCount = await manager
                .getRepository(WatchHistory)
                .createQueryBuilder('history')
                .where('history.userId IS NOT NULL')
                .getCount();
            if (userHistoryCount > 0) counts.push(['watch_history with userId', userHistoryCount]);
        }
        await countAll('recording_session', RecordingSession);
        await countAll('video_quality_inspection', VideoQualityInspectionRecord);
        await countAll('episode_watch_state', EpisodeWatchState);
        await countAll('series_reservation_hint', SeriesReservationHint);
        await countAll('series_repair_state', SeriesRepairRecord);
        await countAll('annict_watch_sync', AnnictWatchSync);
        const transfers = await manager
            .getRepository(MediaTransferJob)
            .createQueryBuilder('transfer')
            .where('transfer.recordedId IS NOT NULL')
            .getCount();
        if (transfers > 0) counts.push(['media_transfer_job with recordedId', transfers]);
        const captures = await manager
            .getRepository(Capture)
            .createQueryBuilder('capture')
            .where('capture.recordedId IS NOT NULL OR capture.videoFileId IS NOT NULL')
            .getCount();
        if (captures > 0) counts.push(['capture linked to recorded/videoFile', captures]);

        assertNoUnbackedRestoreDependencies(counts);
    }
}

void Promise.resolve()
    .then(() => new DBTools().run())
    .then(() => process.exit(0))
    .catch((error: unknown) => {
        // Configuration の監視は CLI の例外時も生きているため、診断の書き出し後に終了する。
        const message = inspect(error, { colors: false });
        process.stderr.write(`${message}\n`, () => process.exit(1));
    });
