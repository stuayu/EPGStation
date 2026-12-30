import { inject, injectable, optional } from 'inversify';
import IRecordedDB from '../../db/IRecordedDB';
import * as apid from '../../../../api';
import DiskSpaceUtil from '../../../util/DiskSpaceUtil';
import IConfigFile from '../../IConfigFile';
import IConfiguration from '../../IConfiguration';
import IReserveDB from '../../db/IReserveDB';
import IProgramDB from '../../db/IProgramDB';
import Reserve from '../../../db/entities/Reserve';
import { resolveEndAt } from '../../../util/ProgramDuration';
import { resolveRecordingTimingConfig } from '../../operator/recording/RecordingTimingConfig';
import {
    DirCandidate,
    resolveStorageFallbackConfig,
    simulateRecordedDirCapacity,
} from '../../operator/recording/RecordedDirCapacity';
import IStorageApiModel from './IStorageApiModel';
import IIPCClient from '../../ipc/IIPCClient';
import { assertStorageMount, resolveStorageDirectory } from '../../operator/storage/StorageMountGuard';
import { inspectRecoveryEvidence } from '../../operator/storage/StorageRecoveryInspection';
import { parseRecoveryEvidence, parseRepublishHistory } from '../../operator/storage/StorageRecoveryEvidence';

@injectable()
export default class StorageApiModel implements IStorageApiModel {
    private config: IConfigFile;
    private reserveDB: IReserveDB;
    private programDB: IProgramDB;

    constructor(
        @inject('IConfiguration') private readonly configuration: IConfiguration,
        @inject('IReserveDB') reserveDB: IReserveDB,
        @inject('IProgramDB') programDB: IProgramDB,
        @inject('IRecordedDB') @optional() private readonly recordedDB?: IRecordedDB,
        @inject('IIPCClient') @optional() private readonly ipc?: IIPCClient,
    ) {
        this.config = configuration.getConfig();
        this.reserveDB = reserveDB;
        this.programDB = programDB;
    }

    /**
     * recorded のディスク情報を返す
     * @return Promise<apid.StorageInfo>
     */
    public async getInfo(): Promise<apid.StorageInfo> {
        const now = Date.now();
        const future = (await this.reserveDB.findFutureForStorage(now)).filter(
            r => r.isSkip === false && r.isConflict === false && r.isOverlap !== true,
        );
        const programIds = [...new Set(future.map(r => r.programId).filter((id): id is number => id !== null))];
        const programs = programIds.length > 0 ? await this.programDB.findIds(programIds) : [];
        const programsById = new Map(programs.map(program => [program.id, program]));
        const storageConfig = resolveStorageFallbackConfig(this.config.recording);
        const tmp =
            typeof this.config.recordedTmp === 'string' ? resolveStorageDirectory(this.config, 'tmp') : undefined;
        const dirs = [...this.config.recorded, ...(tmp === undefined ? [] : [tmp])];
        const probed = await Promise.all(
            dirs.map(async dir => {
                try {
                    await assertStorageMount(dir, storageConfig.probeTimeoutMs);
                    const [usage, filesystemKey] = await Promise.all([
                        DiskSpaceUtil.getWithTimeout(dir.path, storageConfig.probeTimeoutMs),
                        DiskSpaceUtil.getFilesystemKey(dir.path, storageConfig.probeTimeoutMs),
                    ]);
                    return {
                        dir,
                        item: { ...usage, name: dir.name, status: 'available' } as apid.StorageItem,
                        filesystemKey,
                    };
                } catch (err) {
                    const reason =
                        (err as NodeJS.ErrnoException).code === 'STORAGE_MOUNT_UNAVAILABLE' ? 'mount' : 'probe';
                    return {
                        dir,
                        item: {
                            name: dir.name,
                            available: 0,
                            used: 0,
                            total: 0,
                            status: 'unavailable',
                            unavailableReason: reason,
                        } as apid.StorageItem,
                        filesystemKey: undefined,
                    };
                }
            }),
        );
        const items = probed.map(p => p.item);
        const temporary = items.find(item => item.name === 'tmp');
        if (temporary && this.recordedDB) {
            try {
                temporary.publicationPendingCount = await this.recordedDB.countPendingStoragePublications();
            } catch {
                /* DB不明時は数値を表示しない */
            }
            try {
                temporary.publicationReceiptCount = await this.recordedDB.countStorageRecoveryReceipts();
            } catch {
                /* 証跡数不明 */
            }
            try {
                const id = this.configuration.getConfig().recording?.storageReclaimReceiptId;
                const row =
                    typeof id === 'number' && Number.isSafeInteger(id) && id > 0
                        ? await this.recordedDB.findStorageRecoveryReceipt(id)
                        : await this.recordedDB.findStorageRecoveryReviewReceipt();
                if (row !== null) {
                    let e = parseRecoveryEvidence(row.evidenceJson);
                    let republishReceiptId: number | undefined;
                    if (
                        e.recordedId !== row.recordedId ||
                        e.videoFileId !== row.videoFileId ||
                        ![
                            'retained',
                            'reclaiming',
                            'reclaimed',
                            'review-retained',
                            'review-missing',
                            'republished',
                        ].includes(row.reclaimState)
                    )
                        throw new Error('InvalidStorageRecoveryReceipt');
                    if (row.reclaimState === 'republished') {
                        const history = await this.recordedDB.findStorageRecoveryRepublishReceipt(row.id);
                        if (history === null) throw new Error('InvalidStorageRepublishReceipt');
                        // Inspect only the new receipt; never call the obsolete destination current.
                        e = parseRepublishHistory(row, history);
                        republishReceiptId = history.id;
                    }
                    temporary.publicationReclaimReceipt = {
                        id: row.id,
                        recordedId: row.recordedId,
                        videoFileId: row.videoFileId,
                        sha256: e.sha256,
                        state: row.reclaimState as NonNullable<apid.StorageItem['publicationReclaimReceipt']>['state'],
                        ...(row.reviewedAt == null ? {} : { reviewedAt: Number(row.reviewedAt) }),
                        ...(republishReceiptId === undefined ? {} : { republishReceiptId }),
                        verifiedAt: e.verifiedAt,
                        size: e.size,
                        inspection: await inspectRecoveryEvidence(
                            this.configuration.getConfig(),
                            e,
                            storageConfig.probeTimeoutMs,
                        ),
                    };
                }
            } catch {
                /* 状態不明は表示しない */
            }
        }
        const candidates: DirCandidate[] = probed
            .filter(p => p.dir.name !== 'tmp' && p.item.status === 'available')
            .map(p => ({ dir: p.dir, freeBytes: p.item.available, filesystemKey: p.filesystemKey }));

        const simulationReserves = await Promise.all(
            future.map(async (reserve: Reserve) => {
                const program = reserve.programId === null ? null : (programsById.get(reserve.programId) ?? null);
                const reserveTiming = resolveRecordingTimingConfig(
                    this.config.recording,
                    this.config.timeSpecifiedStartMargin,
                    this.config.timeSpecifiedEndMargin,
                    reserve,
                );
                return {
                    id: reserve.id,
                    name: reserve.name,
                    startAt: reserve.startAt,
                    endAt: Math.max(
                        reserve.plannedEndAt ?? 0,
                        program === null ? reserve.endAt : resolveEndAt(reserve.startAt, program.duration),
                    ),
                    channelType: reserve.channelType,
                    isSkip: reserve.isSkip,
                    isConflict: reserve.isConflict,
                    isOverlap: reserve.isOverlap,
                    plannedTunerIndex: reserve.plannedTunerIndex,
                    startMarginMs: reserveTiming.startMarginMs,
                    endMarginMs: reserveTiming.endMarginMs,
                    parentDirectoryName: reserve.parentDirectoryName,
                };
            }),
        );
        const simulation = simulateRecordedDirCapacity(simulationReserves, candidates, storageConfig);
        for (const item of items) {
            if (item.status === 'unavailable' || item.name === 'tmp') continue;
            item.reservedEstimatedSize = simulation.reservedEstimatedSize[item.name] ?? 0;
            const shortfall = simulation.firstInsufficientReserveByDir[item.name];
            if (shortfall !== undefined) {
                item.firstShortfallReserveId = shortfall.id;
                item.firstShortfallReserveStartAt = shortfall.startAt;
                item.firstShortfallReserveName = shortfall.name;
            }
        }

        let retiredRecordingReferences: apid.StorageInfo['retiredRecordingReferences'];
        try {
            retiredRecordingReferences = await this.ipc?.getRetiredRecordingReferences();
        } catch {
            /* IPC unavailable: unknown, not zero */
        }
        return {
            items: items,
            ...(retiredRecordingReferences === undefined ? {} : { retiredRecordingReferences }),
        };
    }
}
