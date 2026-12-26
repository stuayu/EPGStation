import { spawn } from 'child_process';
import { inject, injectable } from 'inversify';
import Recorded from '../../../db/entities/Recorded';
import DiskSpaceUtil from '../../../util/DiskSpaceUtil';
import ProcessUtil from '../../../util/ProcessUtil';
import Util from '../../../util/Util';
import IIPCServer from '../../ipc/IIPCServer';
import ITransferJobDB from '../../db/ITransferJobDB';
import { UNFINISHED_TRANSFER_STATES } from '../../transfer/TransferTypes';
import { assertStorageMount } from './StorageMountGuard';
import { resolveStorageFallbackConfig } from '../recording/RecordedDirCapacity';
import IRecordedDB from '../../db/IRecordedDB';
import IConfigFile, { RecordedDirInfo } from '../../IConfigFile';
import IConfiguration from '../../IConfiguration';
import ILogger from '../../ILogger';
import ILoggerModel from '../../ILoggerModel';
import INotificationDispatcher from '../../notification/INotificationDispatcher';
import IRecordedManageModel from '../recorded/IRecordedManageModel';
import IStorageManageModel from './IStorageManageModel';

/** 対象の録画だけに理由がある失敗。次に古い録画へ進む。 */
const SKIPPABLE_DELETE_ERRORS = [
    'RecordingFileReferenceBusy',
    'AutoEncodeSourceHeld',
    'RecordingContinuationRequiresReview',
    'StorageDeletionNotSafe',
    'RecordingFileSharedPath',
    'RecordedDeletionStagePending',
    'RecordedIsProtected',
    'RecordedIdIsNotFound',
];

@injectable()
export default class StorageManageModel implements IStorageManageModel {
    // 同一ディレクトリでの通知連投を防ぐための最短間隔
    private static readonly NOTIFICATION_INTERVAL_MS = 30 * 60 * 1000;

    private log: ILogger;
    private config: IConfigFile;
    private recordedManage: IRecordedManageModel;
    private recordedDB: IRecordedDB;
    private notification: INotificationDispatcher;

    private isRunning: boolean = false;
    private timerId: NodeJS.Timeout | null = null;
    private lastNotifiedAt: { [name: string]: number } = {};

    constructor(
        @inject('ILoggerModel') logger: ILoggerModel,
        @inject('IConfiguration') private readonly configuration: IConfiguration,
        @inject('IRecordedManageModel') recordedManage: IRecordedManageModel,
        @inject('IRecordedDB') recordedDB: IRecordedDB,
        @inject('INotificationDispatcher') notification: INotificationDispatcher,
        @inject('IIPCServer') private readonly ipc: IIPCServer,
        @inject('ITransferJobDB') private readonly transfers: ITransferJobDB,
    ) {
        this.log = logger.getLogger();
        this.config = configuration.getConfig();
        this.recordedManage = recordedManage;
        this.recordedDB = recordedDB;
        this.notification = notification;
    }

    /**
     * 空き容量チェック開始
     */
    public start(): void {
        const checkList: RecordedDirInfo[] = [];
        for (const r of this.config.recorded) {
            if (typeof r.limitThreshold !== 'undefined') {
                checkList.push(r);
            }
        }

        // 空き容量チェックが必要なければ何もしない
        if (checkList.length === 0) {
            return;
        }

        this.timerId = setInterval(async () => {
            await this.check(checkList).catch(err => {
                this.isRunning = false;
                this.log.system.error('disk check error');
                this.log.system.error(err);
            });
        }, this.config.storageLimitCheckIntervalTime * 1000);
    }

    /**
     * 空き容量をチェックし、空きがなければ録画を削除する
     * @param list: RecordedDirInfo[]
     */
    private async check(list: RecordedDirInfo[]): Promise<void> {
        if (this.isRunning === true) {
            return;
        }
        this.isRunning = true;

        for (const l of list) {
            if (typeof l.limitThreshold !== 'number' || !Number.isFinite(l.limitThreshold) || l.limitThreshold < 0) {
                continue;
            }

            let free: number;
            try {
                await assertStorageMount(
                    l,
                    resolveStorageFallbackConfig(this.configuration.getConfig().recording).probeTimeoutMs,
                );
                free = await this.getFreeSize(l.path);
            } catch (err: any) {
                this.log.system.error(`get disk info error: ${l.path}`);
                this.log.system.error(err);

                continue;
            }
            if (!Number.isFinite(free) || free < 0) continue;
            free = free / 1024 / 1024; // MB に換算

            // 空き容量が閾値を超えたか
            if (free > l.limitThreshold) {
                continue;
            }

            // ディスク残量低下通知 (§7.3, 連投防止のため一定間隔を空ける)
            const now = Date.now();
            if ((this.lastNotifiedAt[l.name] ?? 0) + StorageManageModel.NOTIFICATION_INTERVAL_MS < now) {
                this.lastNotifiedAt[l.name] = now;
                void this.notification.dispatch('storage.lowSpace', {
                    name: l.name,
                    path: l.path,
                    freeMB: Math.floor(free),
                    limitThresholdMB: l.limitThreshold,
                });
            }

            if (typeof l.limitCmd !== 'undefined') {
                this.runLimitCommand(l.limitCmd);
            }

            if (l.action === 'remove') {
                await this.removeOld(l, free);
            }
        }

        this.isRunning = false;
    }

    private runLimitCommand(limitCmd: string): void {
        this.log.system.info(`run storage limit cmd: ${limitCmd}`);
        try {
            const cmds = ProcessUtil.parseCmdStr(limitCmd);
            // 互換性のためここでは全ての環境変数を渡すため env は未指定
            const child = spawn(cmds.bin, cmds.args, { stdio: 'ignore' });
            child.once('error', err => this.log.system.error(err));
            const configured = this.configuration.getConfig().recording?.externalCommandTimeoutSec;
            // 未設定は無期限 (従来どおり)
            if (typeof configured !== 'number' || !Number.isFinite(configured)) return;
            let killTimer: NodeJS.Timeout | undefined;
            const timer = setTimeout(
                () => {
                    child.kill('SIGTERM');
                    killTimer = setTimeout(() => child.kill('SIGKILL'), 5000);
                    killTimer.unref();
                },
                Math.min(86400, Math.max(10, configured)) * 1000,
            );
            timer.unref();
            child.once('close', () => {
                clearTimeout(timer);
                if (killTimer !== undefined) clearTimeout(killTimer);
            });
        } catch (err: any) {
            this.log.system.error(`limit cmd error: ${limitCmd}`);
            this.log.system.error(err);
        }
    }

    private isAutoDeleteEnabled(): boolean {
        return this.configuration.getConfig().recording?.storageAutoDeleteEnabled !== false;
    }

    /** 閾値を回復するまで古い録画を削除する。使用中の録画は飛ばす */
    private async removeOld(dir: RecordedDirInfo, freeMB: number): Promise<void> {
        const threshold = dir.limitThreshold as number;
        const skipped = new Set<number>();
        let free = freeMB;
        while (free <= threshold && this.isAutoDeleteEnabled()) {
            this.log.system.info(`name: ${dir.name}, free: ${free}, threshold: ${threshold}`);

            let recorded: Recorded | null = null;
            try {
                recorded = await this.recordedDB.findOld([...skipped]);
            } catch (err: any) {
                this.log.system.error('failed to find old recorded');
                this.log.system.error(err);
                return;
            }
            if (recorded === null) {
                this.log.system.error('find old recorded error');
                return;
            }

            const recordedId = recorded.id;
            try {
                if (await this.isInUse(recordedId)) {
                    skipped.add(recordedId);
                    continue;
                }
                this.log.system.info(`storage limit remove recorded: ${recordedId}`);
                await this.recordedManage.deleteForStorage(recordedId, async () => {
                    await assertStorageMount(
                        dir,
                        resolveStorageFallbackConfig(this.configuration.getConfig().recording).probeTimeoutMs,
                    );
                    return this.isAutoDeleteEnabled() && !(await this.isInUse(recordedId));
                });
            } catch (err: any) {
                this.log.system.error(err);
                if (!SKIPPABLE_DELETE_ERRORS.includes(err?.message)) return;
                skipped.add(recordedId);
                continue;
            }

            try {
                free = (await this.getFreeSize(dir.path)) / 1024 / 1024;
            } catch (err: any) {
                this.log.system.error(`get disk info error: ${dir.path}`);
                this.log.system.error(err);
                return;
            }
            await Util.sleep(100);
        }
    }

    /**
     * 対象の録画がエンコード待ち・エンコード中・転送中か。
     * 録画中・保全中は候補の条件で、視聴などのファイル参照は削除時の排他で判定する
     */
    private async isInUse(recordedId: number): Promise<boolean> {
        if (this.ipc.getPowerActivity().encodeRecordedIds?.includes(recordedId) === true) return true;
        try {
            const jobs = await this.transfers.findByStates([...UNFINISHED_TRANSFER_STATES]);
            return jobs.some(job => job.recordedId === recordedId);
        } catch (err: any) {
            this.log.system.warn(`transfer jobs unavailable: ${String(err)}`);
            return false;
        }
    }

    /**
     * 空き容量を取得する
     * @param dirPath: ディレクトリパス
     * @return Promise<number>
     */
    private async getFreeSize(dirPath: string): Promise<number> {
        return (
            await DiskSpaceUtil.getWithTimeout(
                dirPath,
                resolveStorageFallbackConfig(this.configuration.getConfig().recording).probeTimeoutMs,
            )
        ).available;
    }

    /**
     * 空き容量チェックを停止
     */
    public stop(): void {
        if (this.timerId !== null) {
            clearInterval(this.timerId);
        }
    }
}
