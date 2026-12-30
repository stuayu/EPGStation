import { inject, injectable, optional } from 'inversify';
import IConfiguration from '../../IConfiguration';
import IConfigFile from '../../IConfigFile';
import ILoggerModel from '../../ILoggerModel';
import IRecordedDB from '../../db/IRecordedDB';
import IVideoFileDB from '../../db/IVideoFileDB';
import { reviewInterruptedReclaim, reviewSelection } from './StorageRecoveryReclaimReview';
import { reclaimRecoveryOriginal, reclaimSelection } from './StorageRecoveryReclaim';
import IIPCServer from '../../ipc/IIPCServer';
import IRecordingManageModel from '../recording/IRecordingManageModel';
import IImportJobManageModel from '../recorded/IImportJobManageModel';
import ITransferJobDB from '../../db/ITransferJobDB';
import { UNFINISHED_TRANSFER_STATES } from '../../transfer/TransferTypes';
import { resolveStorageFallbackConfig } from '../recording/RecordedDirCapacity';
import { capacityFloorBytes } from '../recording/RecordingCapacityLease';
import { resolveStorageDirectory } from './StorageMountGuard';
import {
    pendingPublicationFile,
    recoverPublication,
    recoverRetainedOriginalToAlternative,
} from './StoragePublishRecovery';
import { parseRecoveryEvidence } from './StorageRecoveryEvidence';
import { recordingFileReferences } from './RecordingFileReferences';

export interface RepublishSelection {
    receiptId: number;
    sha256: string;
    destination: string;
}

export function republishSelection(config: IConfigFile): RepublishSelection | null {
    const r = config.recording;
    if (
        process.platform === 'win32' ||
        r?.storageRepublishEnabled !== true ||
        r.storageReclaimEnabled !== false ||
        (r.storageReclaimReviewMode !== undefined && r.storageReclaimReviewMode !== 'none') ||
        typeof r.storageRepublishReceiptId !== 'number' ||
        !Number.isSafeInteger(r.storageRepublishReceiptId) ||
        r.storageRepublishReceiptId <= 0 ||
        r.storageRepublishReceiptId > 2147483647 ||
        typeof r.storageRepublishSha256 !== 'string' ||
        !/^[0-9a-f]{64}$/.test(r.storageRepublishSha256) ||
        typeof r.storageRepublishDestinationDirectory !== 'string' ||
        !r.storageRepublishDestinationDirectory ||
        r.storageRepublishDestinationDirectory.trim() !== r.storageRepublishDestinationDirectory ||
        r.storageRepublishDestinationDirectory === 'tmp'
    )
        return null;
    return {
        receiptId: r.storageRepublishReceiptId,
        sha256: r.storageRepublishSha256,
        destination: r.storageRepublishDestinationDirectory,
    };
}

function republishFingerprint(config: IConfigFile): string {
    return JSON.stringify([config.recording, config.recorded, config.recordedTmp, config.importDirs]);
}

@injectable()
export default class StoragePublishRetryModel {
    private readonly log;
    private timer: ReturnType<typeof setTimeout> | null = null;
    private running = false;
    private enabled = false;
    private cursor = 0;
    private generation = 0;

    constructor(
        @inject('ILoggerModel') logger: ILoggerModel,
        @inject('IConfiguration') private readonly configuration: IConfiguration,
        @inject('IRecordedDB') private readonly recordedDB: IRecordedDB,
        @inject('IIPCServer') private readonly ipc: IIPCServer,
        @inject('IRecordingManageModel') private readonly recording: IRecordingManageModel,
        @inject('IImportJobManageModel') private readonly imports: IImportJobManageModel,
        @inject('ITransferJobDB') private readonly transfers: ITransferJobDB,
        @inject('IVideoFileDB') @optional() private readonly videos?: IVideoFileDB,
    ) {
        this.log = logger.getLogger();
    }

    public isBusy(): boolean {
        return this.running;
    }

    public start(): void {
        if (process.platform === 'win32' || this.enabled) return;
        this.enabled = true;
        this.generation++;
        this.schedule(30000);
    }

    public stop(): void {
        this.enabled = false;
        this.generation++;
        if (this.timer !== null) clearTimeout(this.timer);
        this.timer = null;
    }

    private schedule(ms: number): void {
        if (!this.enabled) return;
        this.timer = setTimeout(async () => {
            this.timer = null;
            try {
                await this.runOnce();
            } catch (err) {
                this.log.system.error('storage publication retry failed');
                this.log.system.error(err);
            } finally {
                const value = this.configuration.getConfig().recording?.storagePublishRetryIntervalSec;
                const seconds =
                    typeof value === 'number' && Number.isFinite(value) && value >= 30 && value <= 3600 ? value : 300;
                this.schedule(seconds * 1000);
            }
        }, ms);
        this.timer.unref?.();
    }

    private async isIdle(): Promise<boolean> {
        const activity = this.ipc.getPowerActivity();
        const counts = this.recording.getPowerCounts();
        const now = Date.now();
        return (
            Number.isFinite(activity.updatedAt) &&
            activity.updatedAt > 0 &&
            activity.updatedAt <= now &&
            now - activity.updatedAt <= 30000 &&
            activity.encodeRunningCount === 0 &&
            activity.encodeWaitingCount === 0 &&
            activity.liveStreamCount === 0 &&
            activity.recordedStreamCount === 0 &&
            counts.recordingCount === 0 &&
            counts.recordingPreparationCount === 0 &&
            !this.imports.hasRunningJobs() &&
            (await this.transfers.findByStates([...UNFINISHED_TRANSFER_STATES])).length === 0
        );
    }

    public async runOnce(): Promise<void> {
        if (process.platform === 'win32' || !this.enabled || this.running || !recordingFileReferences.isAvailable())
            return;
        this.running = true;
        try {
            const config = this.configuration.getConfig();
            const generation = this.generation;
            // Enabled-but-invalid republish selection blocks other storage mutations in this cycle.
            if (config.recording?.storageRepublishEnabled === true) {
                const selection = republishSelection(config);
                if (selection !== null) {
                    try {
                        await this.runRepublish(config, selection, generation);
                    } catch (err) {
                        this.log.system.warn('storage republish deferred or requires review: ' + String(err));
                    }
                }
                return;
            }
            if (reviewSelection(config) !== null) {
                try {
                    if (
                        await reviewInterruptedReclaim(
                            this.recordedDB,
                            () => {
                                if (!this.enabled || generation !== this.generation)
                                    throw new Error('StorageRecoveryReviewDeferred');
                                return this.configuration.getConfig();
                            },
                            async () =>
                                this.enabled &&
                                generation === this.generation &&
                                (await this.isIdle()) &&
                                this.enabled &&
                                generation === this.generation,
                        )
                    ) {
                        this.log.system.info('storage recovery interrupted reclaim reviewed; no files removed');
                        this.ipc.notifyClient();
                        return;
                    }
                } catch (err) {
                    this.log.system.warn(`storage recovery review deferred: ${String(err)}`);
                    return;
                }
            }
            if (this.videos !== undefined && reclaimSelection(config) !== null) {
                try {
                    if (
                        await reclaimRecoveryOriginal(
                            this.recordedDB,
                            this.videos,
                            () => {
                                if (!this.enabled || generation !== this.generation)
                                    throw new Error('StorageRecoveryReclaimDeferred');
                                return this.configuration.getConfig();
                            },
                            async () =>
                                this.enabled &&
                                generation === this.generation &&
                                (await this.isIdle()) &&
                                this.enabled &&
                                generation === this.generation,
                        )
                    ) {
                        this.log.system.info('storage recovery original reclaimed; receipt retained');
                        this.ipc.notifyClient();
                        return;
                    }
                } catch (err) {
                    this.log.system.warn(`storage original reclaim deferred or requires review: ${String(err)}`);
                    return;
                }
            }
            if (!this.enabled || generation !== this.generation) return;
            const name = config.recording?.storagePublishRetryDirectory;
            if (config.recording?.storagePublishRetryEnabled !== true || !name || name === 'tmp') return;
            const source = resolveStorageDirectory(config, 'tmp');
            const destination = resolveStorageDirectory(config, name);
            if (!source || !destination?.mountMarker || !(await this.isIdle())) return;
            const rows = await this.recordedDB.findPendingStoragePublications(this.cursor, 16);
            if (rows.length === 0) {
                this.cursor = 0;
                return;
            }
            for (const row of rows) {
                this.cursor = row.id;
                const file = pendingPublicationFile(row);
                if (!file) continue;
                if (!this.enabled || !(await this.isIdle())) return;
                const release = recordingFileReferences.tryExclusive(row.id);
                if (release === null) continue;
                try {
                    const latest = await this.recordedDB.findId(row.id);
                    const currentFile = latest === null ? null : pendingPublicationFile(latest);
                    if (!currentFile || currentFile.id !== file.id || currentFile.filePath !== file.filePath) continue;
                    const storage = resolveStorageFallbackConfig(config.recording);
                    await recoverPublication(
                        source,
                        destination,
                        row.id,
                        currentFile,
                        async (filePath, size, evidence) => {
                            const current = this.configuration.getConfig();
                            const src = resolveStorageDirectory(current, 'tmp');
                            const dst = resolveStorageDirectory(current, name);
                            if (
                                !this.enabled ||
                                current.recording?.storagePublishRetryEnabled !== true ||
                                current.recording?.storagePublishRetryDirectory !== name ||
                                src?.path !== source.path ||
                                src.mountMarker !== source.mountMarker ||
                                dst?.path !== destination.path ||
                                dst.mountMarker !== destination.mountMarker ||
                                !(await this.isIdle()) ||
                                !this.enabled
                            )
                                throw new Error('StoragePublicationDeferred');
                            await this.recordedDB.commitStoragePublication(
                                row.id,
                                file.id,
                                file.filePath,
                                destination.name,
                                filePath,
                                size,
                                evidence,
                            );
                        },
                        storage.probeTimeoutMs ?? 3000,
                        config.recording?.storageCapacityLeaseEnabled === true
                            ? capacityFloorBytes(storage.marginBytes, destination.limitThreshold)
                            : undefined,
                    );
                    this.log.system.info(
                        `storage publication recovered; original retained: recordedId=${row.id}, source=${file.filePath}, destination=${destination.name}`,
                    );
                    this.ipc.notifyClient();
                } catch (err) {
                    this.log.system.warn(`storage publication pending: ${row.id}: ${String(err)}`);
                } finally {
                    release();
                }
                break;
            }
        } finally {
            this.running = false;
        }
    }

    private async runRepublish(config: IConfigFile, selection: RepublishSelection, generation: number): Promise<void> {
        const fingerprint = republishFingerprint(config);
        const current = (): boolean =>
            this.enabled &&
            this.generation === generation &&
            republishFingerprint(this.configuration.getConfig()) === fingerprint;
        const assertActive = async (): Promise<void> => {
            if (!current() || !(await this.isIdle()) || !current()) throw new Error('StorageRepublishDeferred');
        };
        await assertActive();
        // Reclaim and cleanup use global exclusion; hold the same scope while both copies and DB history are verified.
        const release = recordingFileReferences.tryExclusive();
        if (release === null) return;
        try {
            await assertActive();
            const receipt = await this.recordedDB.findStorageRecoveryReceipt(selection.receiptId);
            if (
                !receipt ||
                receipt.reclaimState !== 'retained' ||
                receipt.reclaimStartedAt !== null ||
                receipt.reclaimedAt !== null ||
                receipt.reviewedAt !== null
            )
                return;
            const proof = parseRecoveryEvidence(receipt.evidenceJson);
            if (proof.sha256 !== selection.sha256 || proof.destination.name === selection.destination) return;
            const row = await this.recordedDB.findId(proof.recordedId);
            if (
                !row ||
                row.isRecording !== false ||
                row.isProtected !== false ||
                row.endReason !== 'storage-publish-recovered' ||
                !['completed', 'partial'].includes(row.recordingStatus ?? '') ||
                row.videoFiles?.length !== 1
            )
                return;
            const file = row.videoFiles[0];
            if (
                file.id !== proof.videoFileId ||
                file.type !== 'ts' ||
                file.isExternalFile !== false ||
                file.parentDirectoryName !== proof.destination.name ||
                file.filePath !== proof.destination.relativePath ||
                Number(file.size) !== proof.size
            )
                return;
            const source = resolveStorageDirectory(config, 'tmp');
            const destination = resolveStorageDirectory(config, selection.destination);
            if (!source?.mountMarker || !destination?.mountMarker) return;
            const storage = resolveStorageFallbackConfig(config.recording);
            await assertActive();
            await recoverRetainedOriginalToAlternative(
                source,
                destination,
                receipt,
                selection.receiptId,
                selection.sha256,
                selection.destination,
                async (_filePath, _size, evidence) => {
                    await assertActive();
                    await this.recordedDB.commitStorageRepublish(receipt, evidence);
                },
                storage.probeTimeoutMs ?? 3000,
                capacityFloorBytes(storage.marginBytes, destination.limitThreshold),
                assertActive,
            );
            this.log.system.info('storage republish committed; original and old evidence retained');
            this.ipc.notifyClient();
        } finally {
            release();
        }
    }
}
