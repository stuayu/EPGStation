import { assertNoAutoEncodeHold } from './AutoEncodeRestoreGuard';
import type { QueryRunner } from 'typeorm';
import { withRestoreTransaction } from '../../DBRestoreUtil';
import AutoEncodeOutbox from '../../db/entities/AutoEncodeOutbox';
import {
    autoEncodeBlocksDeletion,
    discardAutoEncode,
    releaseAutoEncodeSource,
    localAutoEncodeOwner,
    OutboxFinish,
    persistAutoEncodeFinish,
    persistAutoEncodeReview,
    autoEncodeHoldsFile,
    discardAutoEncodeForFile,
} from '../service/encode/AutoEncodeHandoff';
import RecordingContinuationIndex from '../../db/entities/RecordingContinuationIndex';
import {
    RecordingContinuationPlan,
    ContinuationIdentity,
    parseContinuationPlan,
    parseContinuationIdentity,
    continuationOrdinal,
} from '../operator/recording/RecordingContinuationPlan';
import { inject, injectable } from 'inversify';
import { Brackets, DataSource, In, IsNull, MoreThan, Not, Raw, SelectQueryBuilder } from 'typeorm';
import * as apid from '../../../api';
import Recorded from '../../db/entities/Recorded';
import { PRESERVED_END_REASONS } from '../operator/storage/StorageDeletionPolicy';
import RecordedSeriesLink from '../../db/entities/RecordedSeriesLink';
import Series from '../../db/entities/Series';
import SeriesPendingMatch from '../../db/entities/SeriesPendingMatch';
import SeriesEpisode from '../../db/entities/SeriesEpisode';
import SeriesRepairRecord from '../../db/entities/SeriesRepairRecord';
import Thumbnail from '../../db/entities/Thumbnail';
import VideoFile from '../../db/entities/VideoFile';
import StorageRecoveryReceipt from '../../db/entities/StorageRecoveryReceipt';
import StorageRecoveryRepublishReceipt from '../../db/entities/StorageRecoveryRepublishReceipt';
import {
    RecoveryEvidence,
    parseRecoveryEvidence,
    recoveryPath,
    sameRecoveryLocation,
    recoveryTimeMatches,
} from '../operator/storage/StorageRecoveryEvidence';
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
import { jstWeekdaySql, weekdayNumbersFromMask } from './JstWeekdayQuery';

// MySQL commonly uses a case/accent-insensitive TEXT collation. Recovery evidence
// is an immutable byte snapshot, not user-facing prose. Keep the compare bound.
const exactRecoveryText = (connection: DataSource, expected: string, parameter: string) =>
    connection.options?.type === 'mysql'
        ? Raw<string>(column => `CAST(${column} AS BINARY) = CAST(:${parameter} AS BINARY)`, { [parameter]: expected })
        : expected;

@injectable()
export default class RecordedDB implements IRecordedDB {
    // DLNA 公開対象の録画状態 (録画完了・部分録画・旧データの null)。失敗・録画中は含めない
    private static readonly DLNA_PUBLISHABLE_STATUSES: string[] = ['completed', 'partial'];

    // 件数指定の無い一覧でも、IN 句のバインド変数が SQLite の上限を超えないように分割する
    private static readonly FIND_IDS_CHUNK_SIZE = 1000;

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
                await assertNoAutoEncodeHold(queryRunner);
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
    public async countPendingStoragePublications(): Promise<number> {
        const connection = await this.op.getConnection();
        return connection.getRepository(Recorded).countBy({ isRecording: false, endReason: 'storage-publish-failed' });
    }

    public async findPendingStoragePublications(afterId: number, limit: number): Promise<Recorded[]> {
        const connection = await this.op.getConnection();
        const rows = await connection.getRepository(Recorded).find({
            where: {
                id: MoreThan(afterId),
                isRecording: false,
                endReason: 'storage-publish-failed',
                recordingStatus: In(['completed', 'partial']),
            },
            order: { id: 'ASC' },
            take: limit,
            relations: { videoFiles: true },
        });
        return rows;
    }

    public async planRecordingContinuation(plan: RecordingContinuationPlan): Promise<void> {
        const json = JSON.stringify(plan);
        const p = parseContinuationPlan(json);
        const connection = await this.op.getConnection();
        await connection.transaction(async manager => {
            const recorded = await manager.findOneBy(Recorded, { id: p.recordedId });
            const video = await manager.findOneBy(VideoFile, { id: p.videoFileId });
            const session = await manager.findOneBy(RecordingSession, { id: p.sessionId });
            if (
                !recorded ||
                recorded.isRecording !== true ||
                recorded.reserveId !== p.reserveId ||
                !video ||
                video.recordedId !== p.recordedId ||
                video.type !== 'ts' ||
                video.isExternalFile !== false ||
                !session ||
                session.recordedId !== p.recordedId ||
                session.reserveId !== p.reserveId
            )
                throw new Error('RecordingContinuationOwnerChanged');
            const ordinal = continuationOrdinal(p);
            const latest = await manager.findOne(RecordingContinuationIndex, {
                where: { recordedId: p.recordedId },
                order: { segmentNo: 'DESC' },
            });
            if (
                ordinal === 2
                    ? latest !== null
                    : latest === null ||
                      latest.segmentNo !== ordinal - 1 ||
                      latest.sessionId !== p.sessionId ||
                      !['opened', 'closed'].includes(latest.state)
            )
                throw new Error('RecordingContinuationOrdinalChanged');
            if (ordinal > 2 && latest !== null) {
                const previous = parseContinuationPlan(latest.planJson);
                if (
                    previous.root !== p.root ||
                    previous.rootDevice !== p.rootDevice ||
                    previous.rootInode !== p.rootInode ||
                    previous.marker !== p.marker ||
                    previous.destinationName !== p.destinationName ||
                    previous.primaryDevice !== p.primaryDevice ||
                    previous.videoFileId !== p.videoFileId ||
                    previous.reserveId !== p.reserveId ||
                    p.primaryDevice === undefined ||
                    previous.primaryInode !== p.primaryInode
                )
                    throw new Error('RecordingContinuationOwnerChanged');
            }
            const result = await manager.update(
                Recorded,
                { id: p.recordedId, isRecording: true, reserveId: p.reserveId },
                { endReason: 'storage-segmented', recordingStatus: 'partial' },
            );
            if (result.affected !== 1) throw new Error('RecordingContinuationOwnerChanged');
            await manager.insert(RecordingContinuationIndex, {
                recordedId: p.recordedId,
                segmentNo: ordinal,
                sessionId: p.sessionId,
                planJson: json,
                state: 'planned',
                identityJson: null,
                observedSize: null,
                updatedAt: Date.now(),
            });
        });
    }

    public async openRecordingContinuation(
        plan: RecordingContinuationPlan,
        identity: ContinuationIdentity,
    ): Promise<void> {
        const json = JSON.stringify(plan);
        const p = parseContinuationPlan(json);
        const ident = JSON.stringify(parseContinuationIdentity(JSON.stringify(identity)));
        const connection = await this.op.getConnection();
        const result = await connection.getRepository(RecordingContinuationIndex).update(
            {
                recordedId: p.recordedId,
                segmentNo: continuationOrdinal(p),
                sessionId: p.sessionId,
                planJson: json,
                state: 'planned',
                identityJson: IsNull(),
            },
            { identityJson: ident, state: 'opened', updatedAt: Date.now() },
        );
        if (result.affected !== 1) throw new Error('RecordingContinuationStateChanged');
    }

    public async closeRecordingContinuation(
        plan: RecordingContinuationPlan,
        identity: ContinuationIdentity,
        size: number,
    ): Promise<void> {
        const json = JSON.stringify(plan);
        const p = parseContinuationPlan(json);
        const ident = JSON.stringify(parseContinuationIdentity(JSON.stringify(identity)));
        if (!Number.isSafeInteger(size) || size <= 0 || size % 188 !== 0) throw new Error('InvalidContinuationSize');
        const connection = await this.op.getConnection();
        const result = await connection.getRepository(RecordingContinuationIndex).update(
            {
                recordedId: p.recordedId,
                segmentNo: continuationOrdinal(p),
                sessionId: p.sessionId,
                planJson: json,
                state: 'opened',
                identityJson: ident,
                observedSize: IsNull(),
            },
            { state: 'closed', observedSize: size, updatedAt: Date.now() },
        );
        if (result.affected !== 1) throw new Error('RecordingContinuationStateChanged');
    }

    public async findRecordingContinuation(
        recordedId: number,
        sessionId?: number,
    ): Promise<RecordingContinuationIndex | null> {
        return (await this.op.getConnection()).getRepository(RecordingContinuationIndex).findOne({
            where: sessionId === undefined ? { recordedId } : { recordedId, sessionId },
            order: { segmentNo: 'DESC' },
        });
    }

    public async findContinuationReserveIds(): Promise<number[]> {
        const connection = await this.op.getConnection();
        // JSONに保存した予約IDを正とする。セッション/録画が消えても保全証跡は残る。
        const rows = await connection
            .getRepository(RecordingContinuationIndex)
            .find({ select: { planJson: true, recordedId: true, sessionId: true, segmentNo: true } });
        const ids = new Set<number>();
        for (const row of rows) {
            const plan = parseContinuationPlan(row.planJson);
            if (
                plan.recordedId !== row.recordedId ||
                plan.sessionId !== row.sessionId ||
                continuationOrdinal(plan) !== row.segmentNo
            )
                throw new Error('InvalidContinuationIndex');
            ids.add(plan.reserveId);
        }
        return [...ids];
    }

    public async findRecordingContinuations(
        recordedId: number,
        sessionId: number,
    ): Promise<RecordingContinuationIndex[]> {
        return (await this.op.getConnection())
            .getRepository(RecordingContinuationIndex)
            .find({ where: { recordedId, sessionId }, order: { segmentNo: 'ASC' }, take: 8 });
    }

    public async countStorageRecoveryReceipts(): Promise<number> {
        return (await this.op.getConnection()).getRepository(StorageRecoveryReceipt).count();
    }

    public async findStorageRecoveryReceipts(): Promise<StorageRecoveryReceipt[]> {
        return (await this.op.getConnection()).getRepository(StorageRecoveryReceipt).find();
    }

    public async findStorageRecoveryReceipt(id: number): Promise<StorageRecoveryReceipt | null> {
        return (await this.op.getConnection()).getRepository(StorageRecoveryReceipt).findOneBy({ id });
    }

    public async findStorageRecoveryReviewReceipt(): Promise<StorageRecoveryReceipt | null> {
        const repo = (await this.op.getConnection()).getRepository(StorageRecoveryReceipt);
        return (
            (await repo.findOne({ where: { reclaimState: 'reclaiming' }, order: { id: 'ASC' } })) ??
            (await repo.findOne({ where: { reclaimState: 'retained' }, order: { id: 'ASC' } })) ??
            (await repo.findOne({
                where: { reclaimState: In(['review-retained', 'review-missing']) },
                order: { reviewedAt: 'DESC', id: 'DESC' },
            })) ??
            repo.findOne({ where: { reclaimState: 'republished' }, order: { id: 'DESC' } })
        );
    }

    public async beginStorageRecoveryReclaim(receipt: StorageRecoveryReceipt, startedAt: number): Promise<void> {
        const evidence = parseRecoveryEvidence(receipt.evidenceJson);
        if (
            receipt.recordedId !== evidence.recordedId ||
            receipt.videoFileId !== evidence.videoFileId ||
            !Number.isSafeInteger(startedAt) ||
            startedAt < evidence.verifiedAt
        )
            throw new Error('StorageRecoveryReclaimMismatch');
        const connection = await this.op.getConnection();
        await connection.transaction(async manager => {
            const recorded = await manager.findOneBy(Recorded, { id: receipt.recordedId });
            const video = await manager.findOneBy(VideoFile, { id: receipt.videoFileId });
            if (
                recorded === null ||
                recorded.isRecording !== false ||
                recorded.isProtected !== false ||
                recorded.endReason !== 'storage-publish-recovered' ||
                !['completed', 'partial'].includes(recorded.recordingStatus ?? '') ||
                video === null ||
                video.recordedId !== recorded.id ||
                video.isExternalFile !== false ||
                video.type !== 'ts' ||
                video.parentDirectoryName !== evidence.destination.name ||
                video.filePath !== evidence.destination.relativePath ||
                Number(video.size) !== evidence.size
            )
                throw new Error('StorageRecoveryReclaimDestinationChanged');
            const result = await manager.update(
                StorageRecoveryReceipt,
                {
                    id: receipt.id,
                    videoFileId: receipt.videoFileId,
                    recordedId: receipt.recordedId,
                    evidenceJson: exactRecoveryText(connection, receipt.evidenceJson, 'recoveryEvidence'),
                    reclaimState: 'retained',
                    reclaimStartedAt: IsNull(),
                    reclaimedAt: IsNull(),
                    reviewedAt: IsNull(),
                },
                { reclaimState: 'reclaiming', reclaimStartedAt: startedAt },
            );
            if (result.affected !== 1) throw new Error('StorageRecoveryReclaimStateChanged');
        });
    }

    public async reviewStorageRecoveryReclaim(
        receipt: StorageRecoveryReceipt,
        mode: 'retained' | 'missing',
        reviewedAt: number,
    ): Promise<void> {
        const evidence = parseRecoveryEvidence(receipt.evidenceJson);
        const startedAt = Number(receipt.reclaimStartedAt);
        if (
            receipt.reclaimState !== 'reclaiming' ||
            receipt.reclaimStartedAt === null ||
            receipt.reclaimedAt !== null ||
            receipt.reviewedAt !== null ||
            receipt.recordedId !== evidence.recordedId ||
            receipt.videoFileId !== evidence.videoFileId ||
            Number(receipt.verifiedAt) !== evidence.verifiedAt ||
            !Number.isSafeInteger(startedAt) ||
            startedAt < evidence.verifiedAt ||
            !Number.isSafeInteger(reviewedAt) ||
            reviewedAt < startedAt ||
            !['retained', 'missing'].includes(mode)
        )
            throw new Error('StorageRecoveryReviewMismatch');
        const connection = await this.op.getConnection();
        await connection.transaction(async manager => {
            const recorded = await manager.findOneBy(Recorded, { id: receipt.recordedId });
            const video = await manager.findOneBy(VideoFile, { id: receipt.videoFileId });
            if (
                recorded === null ||
                recorded.isRecording !== false ||
                recorded.endReason !== 'storage-publish-recovered' ||
                !['completed', 'partial'].includes(recorded.recordingStatus ?? '') ||
                video === null ||
                video.recordedId !== recorded.id ||
                video.isExternalFile !== false ||
                video.type !== 'ts' ||
                video.parentDirectoryName !== evidence.destination.name ||
                video.filePath !== evidence.destination.relativePath ||
                Number(video.size) !== evidence.size
            )
                throw new Error('StorageRecoveryReviewDestinationChanged');
            const result = await manager.update(
                StorageRecoveryReceipt,
                {
                    id: receipt.id,
                    videoFileId: receipt.videoFileId,
                    recordedId: receipt.recordedId,
                    evidenceJson: exactRecoveryText(connection, receipt.evidenceJson, 'recoveryEvidence'),
                    reclaimState: 'reclaiming',
                    reclaimStartedAt: startedAt,
                    reclaimedAt: IsNull(),
                    reviewedAt: IsNull(),
                },
                { reclaimState: mode === 'retained' ? 'review-retained' : 'review-missing', reviewedAt },
            );
            if (result.affected !== 1) throw new Error('StorageRecoveryReviewStateChanged');
        });
    }

    public async finishStorageRecoveryReclaim(
        receipt: StorageRecoveryReceipt,
        startedAt: number,
        finishedAt: number,
    ): Promise<void> {
        if (!Number.isSafeInteger(finishedAt) || finishedAt < startedAt)
            throw new Error('StorageRecoveryReclaimClockChanged');
        const connection = await this.op.getConnection();
        const result = await connection.getRepository(StorageRecoveryReceipt).update(
            {
                id: receipt.id,
                recordedId: receipt.recordedId,
                videoFileId: receipt.videoFileId,
                evidenceJson: exactRecoveryText(connection, receipt.evidenceJson, 'recoveryEvidence'),
                reclaimState: 'reclaiming',
                reclaimStartedAt: startedAt,
                reclaimedAt: IsNull(),
                reviewedAt: IsNull(),
            },
            { reclaimState: 'reclaimed', reclaimedAt: finishedAt },
        );
        if (result.affected !== 1) throw new Error('StorageRecoveryReclaimStateChanged');
    }

    public async commitStoragePublication(
        recordedId: number,
        videoFileId: number,
        oldPath: string,
        destinationName: string,
        destinationPath: string,
        size: number,
        evidence: RecoveryEvidence,
    ): Promise<void> {
        const json = JSON.stringify(evidence);
        const proof = parseRecoveryEvidence(json);
        if (
            proof.recordedId !== recordedId ||
            proof.videoFileId !== videoFileId ||
            proof.size !== size ||
            recoveryPath(proof.source.root, oldPath) !== recoveryPath(proof.source.root, proof.source.relativePath) ||
            proof.destination.name !== destinationName ||
            proof.destination.relativePath !== destinationPath
        )
            throw new Error('StoragePublicationEvidenceMismatch');
        const connection = await this.op.getConnection();
        await connection.transaction(async manager => {
            // 予約消滅・並行編集・二重commitを拒否する。失敗時は両更新ともrollback。
            const result = await manager.update(
                Recorded,
                {
                    id: recordedId,
                    isRecording: false,
                    endReason: 'storage-publish-failed',
                    recordingStatus: In(['completed', 'partial']),
                },
                { endReason: 'storage-publish-recovered' },
            );
            if (result.affected !== 1) throw new Error('StoragePublicationStateChanged');
            const conflicting = await manager.countBy(VideoFile, {
                id: Not(videoFileId),
                parentDirectoryName: destinationName,
                filePath: destinationPath,
            });
            if (conflicting !== 0) throw new Error('StoragePublicationDestinationReferenced');
            const files = await manager.findBy(VideoFile, { recordedId });
            if (files.length !== 1 || files[0].id !== videoFileId) throw new Error('StoragePublicationFilesChanged');
            const video = await manager.update(
                VideoFile,
                {
                    id: videoFileId,
                    recordedId,
                    parentDirectoryName: exactRecoveryText(connection, 'tmp', 'expectedDirectory'),
                    filePath: exactRecoveryText(connection, oldPath, 'expectedPath'),
                    isExternalFile: false,
                    type: 'ts',
                },
                { parentDirectoryName: destinationName, filePath: destinationPath, size },
            );
            if (video.affected !== 1) throw new Error('StoragePublicationPathChanged');
            // 証跡登録不能なら録画状態・動画path更新もrollbackする。
            await manager.insert(StorageRecoveryReceipt, {
                recordedId,
                videoFileId,
                verifiedAt: proof.verifiedAt,
                evidenceJson: json,
            });
        });
    }

    public async findStorageRecoveryRepublishReceipts(): Promise<StorageRecoveryRepublishReceipt[]> {
        return (await this.op.getConnection()).getRepository(StorageRecoveryRepublishReceipt).find();
    }

    public async findStorageRecoveryRepublishReceipt(
        receiptId: number,
    ): Promise<StorageRecoveryRepublishReceipt | null> {
        return (await this.op.getConnection()).getRepository(StorageRecoveryRepublishReceipt).findOneBy({ receiptId });
    }

    /** DB-only transaction; do not call from a runtime worker until global reference,
     * idle, config and current filesystem evidence are all guarded. */
    public async commitStorageRepublish(receipt: StorageRecoveryReceipt, evidence: RecoveryEvidence): Promise<void> {
        const original = parseRecoveryEvidence(receipt.evidenceJson);
        const json = JSON.stringify(evidence);
        const proof = parseRecoveryEvidence(json);
        if (
            !Number.isSafeInteger(receipt.id) ||
            receipt.id <= 0 ||
            receipt.recordedId !== original.recordedId ||
            receipt.videoFileId !== original.videoFileId ||
            !recoveryTimeMatches(receipt.verifiedAt, original.verifiedAt) ||
            receipt.reclaimState !== 'retained' ||
            receipt.reclaimStartedAt !== null ||
            receipt.reclaimedAt !== null ||
            receipt.reviewedAt !== null ||
            proof.recordedId !== original.recordedId ||
            proof.videoFileId !== original.videoFileId ||
            proof.size !== original.size ||
            proof.sha256 !== original.sha256 ||
            proof.verifiedAt < original.verifiedAt ||
            original.source.marker === null ||
            !sameRecoveryLocation(proof.source, original.source) ||
            proof.destination.name === original.destination.name ||
            proof.destination.root === original.destination.root ||
            (proof.destination.identity.dev === original.destination.identity.dev &&
                proof.destination.identity.ino === original.destination.identity.ino)
        )
            throw new Error('StorageRepublishEvidenceMismatch');
        const connection = await this.op.getConnection();
        // SERIALIZABLE protects cooperative database concurrency; the future runtime
        // caller must still hold the Operator's exclusive reference before file work.
        await connection.transaction('SERIALIZABLE', async manager => {
            const changed = await manager.update(
                StorageRecoveryReceipt,
                {
                    id: receipt.id,
                    recordedId: receipt.recordedId,
                    videoFileId: receipt.videoFileId,
                    verifiedAt: original.verifiedAt,
                    evidenceJson: exactRecoveryText(connection, receipt.evidenceJson, 'recoveryEvidence'),
                    reclaimState: 'retained',
                    reclaimStartedAt: IsNull(),
                    reclaimedAt: IsNull(),
                    reviewedAt: IsNull(),
                },
                { reclaimState: 'republished' },
            );
            if (changed.affected !== 1) throw new Error('StorageRepublishReceiptChanged');
            const recorded = await manager.findOneBy(Recorded, { id: original.recordedId });
            if (
                recorded === null ||
                recorded.isRecording !== false ||
                recorded.isProtected !== false ||
                recorded.endReason !== 'storage-publish-recovered' ||
                !['completed', 'partial'].includes(recorded.recordingStatus ?? '')
            )
                throw new Error('StorageRepublishRecordingChanged');
            const files = await manager.findBy(VideoFile, { recordedId: original.recordedId });
            if (
                files.length !== 1 ||
                files[0].id !== original.videoFileId ||
                files[0].parentDirectoryName !== original.destination.name ||
                files[0].filePath !== original.destination.relativePath ||
                files[0].type !== 'ts' ||
                files[0].isExternalFile !== false ||
                Number(files[0].size) !== original.size
            )
                throw new Error('StorageRepublishPathChanged');
            const conflicts = await manager.countBy(VideoFile, {
                id: Not(original.videoFileId),
                parentDirectoryName: proof.destination.name,
                filePath: proof.destination.relativePath,
            });
            if (conflicts !== 0) throw new Error('StorageRepublishDestinationReferenced');
            const video = await manager.update(
                VideoFile,
                {
                    id: original.videoFileId,
                    recordedId: original.recordedId,
                    parentDirectoryName: exactRecoveryText(connection, original.destination.name, 'expectedDirectory'),
                    filePath: exactRecoveryText(connection, original.destination.relativePath, 'expectedPath'),
                    type: 'ts',
                    isExternalFile: false,
                    size: original.size,
                },
                {
                    parentDirectoryName: proof.destination.name,
                    filePath: proof.destination.relativePath,
                    size: proof.size,
                },
            );
            if (video.affected !== 1) throw new Error('StorageRepublishPathChanged');
            await manager.insert(StorageRecoveryRepublishReceipt, {
                receiptId: receipt.id,
                recordedId: original.recordedId,
                videoFileId: original.videoFileId,
                verifiedAt: proof.verifiedAt,
                originalEvidenceJson: receipt.evidenceJson,
                evidenceJson: json,
            });
        });
    }

    public async finishWithAutoEncode(input: OutboxFinish): Promise<void> {
        const db = await this.op.getConnection(),
            owner = localAutoEncodeOwner();
        await this.promieRetry.run(() => persistAutoEncodeFinish(db, input, owner));
    }
    public async holdAutoEncodeForReview(input: OutboxFinish): Promise<void> {
        await persistAutoEncodeReview(await this.op.getConnection(), input, localAutoEncodeOwner());
    }
    public async autoEncodeHoldsFile(recordedId: number, videoFileId: number): Promise<boolean> {
        return autoEncodeHoldsFile(await this.op.getConnection(), recordedId, videoFileId);
    }
    public async discardAutoEncodeForFile(recordedId: number, videoFileId: number): Promise<void> {
        await discardAutoEncodeForFile(await this.op.getConnection(), recordedId, videoFileId);
    }
    public async autoEncodeStatus(): Promise<apid.AutoEncodeStatus> {
        const db = await this.op.getConnection(),
            owner = localAutoEncodeOwner();
        const result = {
            pending: 0,
            accepted: 0,
            review: 0,
            unknown: !owner,
        };
        if (!owner) return result;
        const counts = await db
            .getRepository(AutoEncodeOutbox)
            .createQueryBuilder('o')
            .select('o.state', 'state')
            .addSelect('COUNT(*)', 'n')
            .where('(o.owner = :owner OR (o.owner IS NULL AND o.state = :review))', { owner, review: 'review' })
            .andWhere('o.state IN (:...states)', { states: ['pending', 'accepted', 'review'] })
            .groupBy('o.state')
            .getRawMany();
        for (const r of counts) {
            if (r.state === 'pending' || r.state === 'accepted' || r.state === 'review')
                result[r.state as 'pending' | 'accepted' | 'review'] = Number(r.n);
        }
        return result;
    }
    public async autoEncodeBusy(): Promise<boolean> {
        const repo = (await this.op.getConnection()).getRepository(AutoEncodeOutbox);
        // 要確認は実行されないため含めない
        return repo.existsBy({ state: In(['pending', 'accepted']) });
    }
    public async autoEncodeHold(recordedId?: number): Promise<boolean> {
        return autoEncodeBlocksDeletion(await this.op.getConnection(), recordedId);
    }
    public async releaseAutoEncodeSource(recordedId: number, sourceId: number): Promise<void> {
        await releaseAutoEncodeSource(await this.op.getConnection(), recordedId, sourceId);
    }
    public async discardAutoEncode(recordedId: number): Promise<void> {
        await discardAutoEncode(await this.op.getConnection(), recordedId);
    }

    public async updateRecordingResult(recordedId: apid.RecordedId, values: RecordedResultUpdateValues): Promise<void> {
        const connection = await this.op.getConnection();
        await this.promieRetry.run(() =>
            connection.createQueryBuilder().update(Recorded).set(values).where({ id: recordedId }).execute(),
        );
    }

    public async updateRecordedServiceId(recordedId: apid.RecordedId, serviceId: number): Promise<void> {
        const connection = await this.op.getConnection();
        await this.promieRetry.run(() =>
            connection
                .createQueryBuilder()
                .update(Recorded)
                .set({ recordedServiceId: serviceId })
                .where({ id: recordedId })
                .execute(),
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
                query: 'exists (select 1 from video_file originalFile where originalFile.recordedId = recorded.id and originalFile.type <> :type)',
                values: {
                    type: 'encoded',
                },
            });
        }

        // 未視聴のみ (録画単位。視聴履歴に完了 (watched) がない録画)
        if (option.unwatched === true) {
            querys.push({
                query:
                    'not exists (select 1 from watch_history watchedHistory' +
                    ' where watchedHistory.recordedId = recorded.id and watchedHistory.status = :watchedStatus)',
                values: {
                    watchedStatus: 'watched',
                },
            });
        }

        // 曜日 (日本時間。開始時刻から求める。件数とページの両方に効くよう DB 側で絞る)
        if (typeof option.weekdays !== 'undefined') {
            const weekdayNumbers = weekdayNumbersFromMask(option.weekdays);
            querys.push({
                query:
                    weekdayNumbers.length === 0
                        ? '1 = 0'
                        : `${jstWeekdaySql(connection.options.type, 'recorded.startAt')} in (:...weekdayNumbers)`,
                values: {
                    weekdayNumbers,
                },
            });
        }

        // where セット
        for (const q of querys) {
            queryBuilder = queryBuilder.andWhere(q.query, q.values);
        }

        // 件数の集計・並べ替え・ページの切り出しは recorded だけで DB に行わせる。関連表を結合したまま
        // skip / take すると、全件を結合した結果から ID を DISTINCT で取り直すため、索引が効かない
        const countBuilder = queryBuilder.clone().select('count(*)', 'total');
        const pageBuilder = queryBuilder.select('recorded.id', 'id');

        // offset
        if (typeof option.offset !== 'undefined' && option.offset > 0) {
            pageBuilder.offset(option.offset);
            // MySQL は limit の無い offset を受け付けない
            pageBuilder.limit(Number.MAX_SAFE_INTEGER);
        }

        // limit
        if (typeof option.limit !== 'undefined' && option.limit > 0) {
            pageBuilder.limit(option.limit);
        }

        // order by (トル数順も DB で offset / limit より前に適用する)
        if (option.sortBy === 'toruCount') {
            pageBuilder
                // 生の CASE 式は orderBy に渡せないので、計算列を選択して列 alias で順序付ける
                .addSelect('CASE WHEN recorded.toruCount IS NULL THEN 1 ELSE 0 END', 'toruCountIsNull')
                .orderBy('toruCountIsNull', 'ASC')
                .addOrderBy('recorded.toruCount', 'DESC')
                .addOrderBy('recorded.startAt', 'DESC')
                .addOrderBy('recorded.id', 'DESC');
        } else {
            // 開始時刻が同じ録画がページの境目で入れ替わらないように id でも順序を決める。
            // キーワードは部分一致なので、startAt の索引を順に辿ると全件走査より遅い (`+ 0` で索引を避ける)
            const direction = option.isReverse ? 'ASC' : 'DESC';
            const column = typeof option.keyword === 'undefined' ? 'recorded.startAt' : 'recorded.startAt + 0';
            pageBuilder.orderBy(column, direction).addOrderBy('recorded.id', direction);
        }

        const [rows, count] = await this.promieRetry.run(() => {
            return Promise.all([
                pageBuilder.getRawMany<{ id: number }>(),
                countBuilder.getRawOne<{ total: string | number }>(),
            ]);
        });

        // ページに載る録画だけ関連データを読み込み、DB が返した順に並べ直す
        const recordedIds = rows.map(row => row.id);
        const found = new Map<number, Recorded>();
        for (let i = 0; i < recordedIds.length; i += RecordedDB.FIND_IDS_CHUNK_SIZE) {
            const chunk = recordedIds.slice(i, i + RecordedDB.FIND_IDS_CHUNK_SIZE);
            const records = await this.promieRetry.run(() => {
                return this.findIds(chunk, columnOption);
            });
            for (const record of records) found.set(record.id, record);
        }
        const result = recordedIds.flatMap(id => found.get(id) ?? []);

        return [result, Number(count?.total ?? 0)];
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
            .select('count(*)', 'cnt')
            .addSelect('recorded.channelId', 'channelId')
            .groupBy('recorded.channelId');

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
     * 自動削除の対象にする一番古い録画を返す (ID 順)
     * @param excludeIds: 今回の周期で削除できなかった録画
     * @return Promise<Recorded | null>
     */
    public async findOld(excludeIds: number[] = []): Promise<Recorded | null> {
        const connection = await this.op.getConnection();

        const queryBuilder = connection
            .getRepository(Recorded)
            .createQueryBuilder('recorded')
            .where({
                isProtected: false,
                isRecording: false,
            })
            .orderBy('recorded.id', 'ASC')
            .leftJoinAndSelect('recorded.videoFiles', 'videoFiles')
            .leftJoinAndSelect('recorded.thumbnails', 'thumbnails')
            .leftJoinAndSelect('recorded.dropLogFile', 'dropLogFile')
            .leftJoinAndSelect('recorded.tags', 'tags');
        queryBuilder.andWhere('(recorded.endReason IS NULL OR recorded.endReason NOT IN (:...preserved))', {
            preserved: PRESERVED_END_REASONS,
        });
        // 自動エンコードの依頼が残る録画は、元ファイルを消さない
        const held = queryBuilder
            .subQuery()
            .select('1')
            .from(AutoEncodeOutbox, 'held')
            .where('held.recordedId = recorded.id')
            .andWhere('held.state <> :retired')
            .getQuery();
        queryBuilder.andWhere(`NOT EXISTS ${held}`, { retired: 'retired' });
        if (excludeIds.length > 0) queryBuilder.andWhere('recorded.id NOT IN (:...excludeIds)', { excludeIds });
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
