import * as path from 'path';
import { inject, injectable } from 'inversify';
import MediaTransferJob from '../../db/entities/MediaTransferJob';
import IDlnaDB from '../db/IDlnaDB';
import ITransferJobDB from '../db/ITransferJobDB';
import IConfiguration from '../IConfiguration';
import { RecordedDirInfo } from '../IConfigFile';
import ILogger from '../ILogger';
import ILoggerModel from '../ILoggerModel';
import IIPCServer from '../ipc/IIPCServer';
import IRecordingManageModel from '../operator/recording/IRecordingManageModel';
import {
    DirCandidate,
    resolveStorageFallbackConfig,
    selectRecordedDir,
} from '../operator/recording/RecordedDirCapacity';
import DiskSpaceUtil from '../../util/DiskSpaceUtil';
import { DlnaConfig } from '../dlna/DlnaConfig';
import IDlnaSidecarClient from '../dlna/sidecar/IDlnaSidecarClient';
import IDlnaSyncModel from '../dlna/sync/IDlnaSyncModel';
import {
    DLNA_SIDECAR_ERROR_CODE,
    DlnaMoveResult,
    DlnaSidecarError,
    DlnaTransferEvent,
} from '../dlna/sidecar/DlnaSidecarProtocol';
import ITransferRegistrar, { TransferRegistrationResult } from './ITransferRegistrar';
import ITransferJobManageModel, {
    TransferCreateOption,
    TransferPreviewOption,
    TransferReceiveStatus,
} from './ITransferJobManageModel';
import { resolveTransferConfig, ResolvedTransferConfig } from './TransferConfig';
import StreamSavePolicy from './StreamSavePolicy';
import TransferPolicy from './TransferPolicy';
import { assertTransferTransition, isTerminalTransferState } from './TransferStateMachine';
import { parseTransferMeta, parseTransferProtection } from './TransferJobView';
import {
    TransferError,
    TransferMode,
    TransferPreviewItem,
    TransferPreviewResult,
    TransferProgressEvent,
    TransferProtection,
    TransferRejectCode,
    TransferState,
    UNFINISHED_TRANSFER_STATES,
} from './TransferTypes';

/** 実行中の 1 件 (メモリ上だけ。DB の状態と食い違えば DB を正とする) */
interface RunContext {
    jobId: number;
    deviceId: number;
    transferId: string;
    mode: 'start' | 'resume';
    abort: AbortController;
    // 利用者が取消を依頼した
    cancelRequested: boolean;
    // sidecar へ startMove / resumeMove を送った (以後、late の通知を受け付ける必要がある)
    sidecarStarted: boolean;
    // sidecar の応答 (完了または失敗) を受け取った。以後は取消を受け付けない
    settled: boolean;
}

/** 進捗のサンプル (DB 書き込みと通知の間引きに使う) */
interface ProgressSample {
    bytes: number;
    at: number;
    bytesPerSec: number;
    pushedAt: number;
    dbAt: number;
}

/** 受信セッション (sidecar の受信は 1 つだけ) */
interface ReceiveSession {
    receiveId: string;
    interface: string;
    port: number;
    baseUrl: string | null;
    outputDir: string;
    allowedSourceCount: number;
    startedAt: number;
}

/**
 * レコーダーとの転送ジョブを管理する (Operator)。
 *
 * 安全の要点:
 * - 同じ (deviceId, objectId) の未完了ジョブは 1 件まで (作成時にトランザクション内で検査)
 * - FINALIZE を送った後は取り消さない。途中で切れたら resumeMove で最終化するか、手動解決に回す
 * - 再起動後に機器へ再転送するのは、何も送っていないことが確かなジョブだけ
 */
@injectable()
export default class TransferJobManageModel implements ITransferJobManageModel {
    // 定期の実行待ちの間隔 (ms)。録画終了や転送終了の契機でも kick する
    public static readonly PUMP_INTERVAL_MS = 10 * 1000;
    // 再起動後の復旧で sidecar の起動を待つ上限 (ms)
    public static readonly SIDECAR_WAIT_MS = 60 * 1000;
    // 進捗の DB 書き込みの間隔 (ms)。FINALIZE の反転は即時に書く
    public static readonly DB_PROGRESS_INTERVAL_MS = 5 * 1000;
    // 進捗の Socket.IO 通知の間隔 (ms)
    public static readonly PUSH_PROGRESS_INTERVAL_MS = 1000;
    // 1 回の作成で受け付ける最大件数
    public static readonly MAX_OBJECTS_PER_REQUEST = 200;
    // 完了後に機器のコピー残数を取り直す間隔 (ms) と回数。機器の更新は遅れるため、変わるまで取り直す (約 2 分)
    public static readonly COPY_COUNT_REFRESH_INTERVAL_MS = 10 * 1000;
    public static readonly COPY_COUNT_REFRESH_MAX_ATTEMPTS = 12;

    private log: ILogger;
    private started = false;
    private stopped = false;
    private recovering = false;
    private pumping = false;
    private pumpAgain = false;
    private timer: ReturnType<typeof setInterval> | null = null;
    private readonly running = new Map<number, RunContext>();
    private readonly transferToJob = new Map<string, number>();
    private readonly progress = new Map<number, ProgressSample>();
    private readonly queues = new Map<number, Promise<unknown>>();
    private receive: ReceiveSession | null = null;
    private readonly receiveJobs = new Map<string, number>();
    /** VERIFYING 中の重複完了通知・再試行から同じ録画を二重登録しない。 */
    private readonly registeringJobs = new Set<number>();
    /** 完了後のコピー残数の取り直しの待ちタイマー。停止時に解除する。 */
    private readonly copyCountTimers = new Set<ReturnType<typeof setTimeout>>();

    constructor(
        @inject('ILoggerModel') logger: ILoggerModel,
        @inject('IConfiguration') private readonly configuration: IConfiguration,
        @inject('IDlnaDB') private readonly dlnaDB: IDlnaDB,
        @inject('ITransferJobDB') private readonly jobDB: ITransferJobDB,
        @inject('IDlnaSidecarClient') private readonly sidecar: IDlnaSidecarClient,
        @inject('IRecordingManageModel') private readonly recording: IRecordingManageModel,
        @inject('ITransferRegistrar') private readonly registrar: ITransferRegistrar,
        @inject('IIPCServer') private readonly ipc: IIPCServer,
        @inject('IDlnaSyncModel') private readonly dlnaSync: IDlnaSyncModel | null = null,
    ) {
        this.log = logger.getLogger();
    }

    private get transferConfig(): ResolvedTransferConfig {
        return resolveTransferConfig(this.configuration.getConfig().transfer);
    }

    /** sidecar の通知購読を 1 回だけ行い、再起動後の復旧を始める */
    public start(): void {
        if (this.started === true) return;
        this.started = true;
        this.stopped = false;
        this.sidecar.on('event', this.onSidecarEvent);
        this.timer = setInterval(() => this.kick(), TransferJobManageModel.PUMP_INTERVAL_MS);
        this.timer.unref?.();
        this.recovering = true;
        this.recoverOnStartup()
            .catch(err => this.log.system.error(`transfer recovery failed: ${errorCodeOf(err)}`))
            .finally(() => {
                this.recovering = false;
                this.kick();
            });
    }

    public async stop(): Promise<void> {
        this.stopped = true;
        if (this.timer !== null) clearInterval(this.timer);
        this.timer = null;
        for (const timer of this.copyCountTimers) clearTimeout(timer);
        this.copyCountTimers.clear();
        if (this.started === true) this.sidecar.off('event', this.onSidecarEvent);
        this.started = false;
    }

    // ---------------------------------------------------------------- 事前確認・作成

    public async preview(option: TransferPreviewOption): Promise<TransferPreviewResult> {
        return (await this.evaluateOptions(option)).result;
    }

    public async create(option: TransferCreateOption): Promise<number[]> {
        const evaluated = await this.evaluateOptions(option);
        if (evaluated.result.canCreate === false) {
            const rejects = evaluated.result.items.flatMap(item => item.rejects);
            throw new TransferError('TRANSFER_REJECTED', 409, `rejects: ${[...new Set(rejects)].join(',')}`);
        }
        if (evaluated.result.requiresAcknowledgement === true && option.acknowledgeWarnings !== true) {
            throw new TransferError('WARNINGS_NOT_ACKNOWLEDGED', 409);
        }

        const ids: number[] = [];
        for (const entry of evaluated.entries) {
            const now = Date.now();
            const row = Object.assign(new MediaTransferJob(), {
                deviceId: option.deviceId,
                objectId: entry.objectId,
                resourceIndex: option.resourceIndex ?? null,
                title: entry.title,
                // 選ばれた方式のまま保存する。Move に固定すると、ストリーム保存が Move として実行されてしまう
                mode: option.mode as TransferMode,
                state: 'QUEUED',
                totalBytes: entry.totalBytes,
                transferredBytes: 0,
                outputPath: null,
                sha256: null,
                sidecarTransferId: null,
                finalizeSent: false,
                protectionBefore: entry.protection === null ? null : JSON.stringify(entry.protection),
                protectionAfter: null,
                meta: JSON.stringify(entry.meta),
                error: null,
                recordedId: null,
                attempts: 1,
                createdAt: now,
                updatedAt: now,
                startedAt: null,
                finishedAt: null,
            });
            const saved = await this.jobDB.insertJobIfNoUnfinished(row, {
                state: 'QUEUED',
                message: '事前確認を経て作成した',
                at: now,
            });
            ids.push(saved.id);
            this.log.system.info(`transfer job created: id: ${saved.id} deviceId: ${option.deviceId}`);
        }
        this.kick();

        return ids;
    }

    /**
     * 事前確認の本体。作成と事前確認で同じ判定を使う。機器へは probe だけを送る (Move はしない)
     * @param option: TransferPreviewOption
     * @return Promise<{ result, entries }> entries は作成時に使う行の情報
     */
    private async evaluateOptions(option: TransferPreviewOption): Promise<{
        result: TransferPreviewResult;
        entries: Array<{
            objectId: string;
            title: string;
            totalBytes: number | null;
            protection: TransferProtection | null;
            meta: {
                channelName: string | null;
                startAt: number | null;
                durationSec: number | null;
                description: string | null;
            };
        }>;
    }> {
        if (option.mode !== 'move' && option.mode !== 'copy' && option.mode !== 'stream')
            throw new TransferError('INVALID_MODE', 400);
        const objectIds = [...new Set(option.objectIds)];
        if (objectIds.length === 0 || objectIds.length > TransferJobManageModel.MAX_OBJECTS_PER_REQUEST) {
            throw new TransferError('INVALID_OBJECT_IDS', 400);
        }
        const resourceIndex = option.resourceIndex ?? null;
        if (resourceIndex !== null && (Number.isInteger(resourceIndex) === false || resourceIndex < 1)) {
            throw new TransferError('INVALID_RESOURCE_INDEX', 400);
        }
        if (this.configuration.getConfig().dlna?.enabled !== true) throw new TransferError('DLNA_DISABLED', 503);
        if (this.sidecar.isRunning() === false) throw new TransferError('SIDECAR_UNAVAILABLE', 503);

        const device = await this.dlnaDB.findDeviceById(option.deviceId);
        if (device === null) throw new TransferError('DEVICE_NOT_FOUND', 404);

        const rows = await this.dlnaDB.findItemsByObjectIds(option.deviceId, objectIds);
        const byObjectId = new Map(rows.map(row => [row.objectId, row]));

        const items: TransferPreviewItem[] = [];
        const entries: Array<{
            objectId: string;
            title: string;
            totalBytes: number | null;
            protection: TransferProtection | null;
            meta: {
                channelName: string | null;
                startAt: number | null;
                durationSec: number | null;
                description: string | null;
            };
        }> = [];

        for (const objectId of objectIds) {
            const row = byObjectId.get(objectId);
            if (row === undefined) {
                items.push({
                    objectId,
                    title: '',
                    totalBytes: null,
                    protection: null,
                    warnings: [],
                    rejects: ['ITEM_NOT_FOUND'],
                });
                continue;
            }

            const metadata = parseJsonRecord(row.metadata);
            const isItem = row.kind === 'item';
            const protection = parseTransferProtection(row.protection);
            const cachedSize = cachedSizeOf(row.resources, resourceIndex);
            const rejects: TransferRejectCode[] = [];
            let totalBytes = cachedSize;
            if (isItem === true) {
                try {
                    const probe = await this.sidecar.call(
                        'probe',
                        { location: device.location, objectId, resourceIndex, timeRange: null },
                        { timeoutMs: 30 * 1000 },
                    );
                    totalBytes = probe.probe.contentLength ?? cachedSize;
                } catch (err: unknown) {
                    this.log.system.warn(`transfer preview probe failed: ${errorCodeOf(err)}`);
                    rejects.push('PROBE_FAILED');
                }
            }

            const unfinished = await this.jobDB.findUnfinishedByObject(option.deviceId, objectId);
            if (unfinished !== null) rejects.push('ALREADY_UNFINISHED');

            const evaluated = TransferPolicy.evaluatePreview({
                mode: option.mode,
                isItem,
                isProtected: metadata.isProtected === true,
                // ストリーム保存の許可。Move を試さず、録画一覧のメタデータだけで判定する (判定規則は StreamSavePolicy)
                streamSaveAllowed:
                    option.mode === 'stream' &&
                    StreamSavePolicy.canSaveStream(streamSaveInputOf(row.resources, resourceIndex, metadata)),
                // 三値。unknown (旧キャッシュ・機器が省略) は拒否しない。拒否は unsupported のときだけ
                moveSupport: TransferPolicy.readMoveSupportStatus(metadata.moveSupport),
                protection,
                totalBytes,
                space: isItem === true ? await this.evaluateSpace(totalBytes) : 'ok',
            });
            items.push({
                objectId,
                title: row.title,
                totalBytes,
                protection,
                warnings: evaluated.warnings,
                rejects: [...rejects, ...evaluated.rejects],
            });
            entries.push({
                objectId,
                title: row.title,
                totalBytes,
                protection,
                meta: {
                    channelName: row.channelName ?? null,
                    startAt: row.startAt === null ? null : Number(row.startAt),
                    durationSec: row.durationSec ?? null,
                    description: null,
                },
            });
        }

        const result: TransferPreviewResult = {
            deviceId: option.deviceId,
            mode: option.mode,
            canCreate: items.every(item => item.rejects.length === 0),
            requiresAcknowledgement: items.some(item => item.warnings.length > 0),
            items,
        };

        return { result, entries };
    }

    /**
     * 保存先の空きで転送できるかを判定する (振り替え後の候補を含む)
     * @param totalBytes: number | null
     * @return Promise<'ok' | 'insufficient' | 'unknown' | 'no-dir'>
     */
    private async evaluateSpace(totalBytes: number | null): Promise<'ok' | 'insufficient' | 'unknown' | 'no-dir'> {
        const config = this.configuration.getConfig();
        const candidates = await this.buildCandidates(config.recorded);
        if (candidates.length === 0) return 'no-dir';
        const margin = resolveStorageFallbackConfig(config.recording).marginBytes;
        const selected = selectRecordedDir(candidates, (totalBytes ?? 0) + margin);
        if (selected === null) return 'no-dir';
        if (selected.reason === 'insufficient') return 'insufficient';
        if (selected.reason === 'unknown') return 'unknown';

        return 'ok';
    }

    // ---------------------------------------------------------------- 取消・再試行・手動解決

    public async cancel(jobId: number): Promise<void> {
        await this.serialize(jobId, async () => {
            const job = await this.requireJob(jobId);
            if (job.mode === 'receive') throw new TransferError('NOT_CANCELABLE', 409);

            const state = job.state as TransferState;
            if (state === 'QUEUED') {
                await this.transitionJob(jobId, 'CANCELLED', { message: '実行前に取り消した' });

                return;
            }
            // FINALIZE 送信後は状態が FINALIZING などへ進むため、状態より先に送信済みかを見て理由を明確にする
            if (job.finalizeSent === true) throw new TransferError('FINALIZE_SENT', 409);
            if (state !== 'PREPARING' && state !== 'TRANSFERRING') throw new TransferError('NOT_CANCELABLE', 409);

            const ctx = this.running.get(jobId);
            if (ctx === undefined) {
                // 実行中の記録が無い (復旧前の残り)。機器へ送っていない扱いで閉じる
                await this.transitionJob(jobId, 'CANCELLED', { message: '実行中の記録が無いため取り消した' });

                return;
            }
            if (ctx.settled === true) throw new TransferError('NOT_CANCELABLE', 409);

            // 中断は signal で sidecar へ cancel RPC が送られる。結果 (CANCELLED) は runMove 側で閉じる
            ctx.cancelRequested = true;
            ctx.abort.abort();
            this.log.system.info(`transfer cancel requested: ${jobId}`);
        });
    }

    public async retry(jobId: number): Promise<void> {
        const job = await this.requireJob(jobId);
        if (job.mode === 'receive') throw new TransferError('NOT_RETRYABLE', 409);
        if (this.running.has(jobId) === true) throw new TransferError('NOT_RETRYABLE', 409);
        const state = job.state as TransferState;
        if (state !== 'FAILED' && state !== 'CANCELLED') throw new TransferError('NOT_RETRYABLE', 409);

        if (job.finalizeSent === true) {
            // FINALIZE 後の失敗は機器側で移動が済んでいる。ファイルがあり検証値が残っている取り込み失敗だけ、登録し直す
            if (state === 'FAILED' && job.sha256 !== null && job.outputPath !== null && job.recordedId === null) {
                await this.serialize(jobId, () =>
                    this.transitionJob(jobId, 'VERIFYING', { message: '取り込みを再試行する' }),
                );
                this.fireRegister(jobId, { filePath: job.outputPath, expectedBytes: null, expectedSha256: job.sha256 });

                return;
            }
            throw new TransferError('RETRY_REFUSED', 409, 'finalize was sent; resolve manually');
        }

        if (job.deviceId !== null && job.objectId !== null) {
            const unfinished = await this.jobDB.findUnfinishedByObject(job.deviceId, job.objectId);
            if (unfinished !== null) throw new TransferError('ALREADY_UNFINISHED', 409);
        }

        await this.serialize(jobId, () =>
            this.transitionJob(jobId, 'QUEUED', {
                message: `再試行 (試行 ${job.attempts + 1})`,
                patch: {
                    attempts: job.attempts + 1,
                    error: null,
                    outputPath: null,
                    sidecarTransferId: null,
                    transferredBytes: 0,
                    startedAt: null,
                    finishedAt: null,
                },
            }),
        );
        this.kick();
    }

    public async resume(jobId: number): Promise<void> {
        const job = await this.requireJob(jobId);
        if (job.mode === 'receive') throw new TransferError('NOT_RESUMABLE', 409);
        if (job.state !== 'RECOVERY_REQUIRED' || this.running.has(jobId) === true) {
            throw new TransferError('NOT_RESUMABLE', 409);
        }
        // 再開は保存済みの再開情報 (転送 ID と保存先) で最終化をやり直す。無ければ機器へ何も送らない
        if (job.sidecarTransferId === null || job.outputPath === null || job.deviceId === null) {
            throw new TransferError('RESUME_UNAVAILABLE', 409);
        }
        if (this.sidecar.isRunning() === false) throw new TransferError('SIDECAR_UNAVAILABLE', 503);
        // 同じ機器への転送と重ねない (最終化の応答が取り違えられないように)
        for (const ctx of this.running.values()) {
            if (ctx.deviceId === job.deviceId) throw new TransferError('DEVICE_BUSY', 409);
        }

        await this.jobDB.addEvent(jobId, {
            state: 'RECOVERY_REQUIRED',
            message: '利用者の指示で再開する (受信済みのデータの最終化をやり直す)',
            at: Date.now(),
        });
        // 結果は状態の変化で知らせる。runMove の失敗は内部で状態へ反映する
        void this.runMove(jobId, 'resume');
    }

    public async resolve(jobId: number, action: 'complete' | 'fail'): Promise<void> {
        if (action !== 'complete' && action !== 'fail') throw new TransferError('INVALID_ACTION', 400);
        const job = await this.requireJob(jobId);
        if (job.state !== 'RECOVERY_REQUIRED') throw new TransferError('NOT_RESOLVABLE', 409);

        if (action === 'fail') {
            await this.serialize(jobId, () =>
                this.transitionJob(jobId, 'FAILED', {
                    message: '利用者が失敗として閉じた',
                    patch: { error: 'MANUALLY_FAILED' },
                }),
            );

            return;
        }

        if (job.outputPath === null) throw new TransferError('NO_OUTPUT', 409);
        await this.serialize(jobId, () =>
            this.transitionJob(jobId, 'VERIFYING', { message: '手動解決: 取り込みを行う' }),
        );
        this.fireRegister(jobId, { filePath: job.outputPath, expectedBytes: null, expectedSha256: job.sha256 });
    }

    // ---------------------------------------------------------------- ダビング受信

    public async startReceive(interfaceAddress: string): Promise<TransferReceiveStatus> {
        if (this.configuration.getConfig().dlna?.enabled !== true) throw new TransferError('DLNA_DISABLED', 503);
        if (this.sidecar.isRunning() === false) throw new TransferError('SIDECAR_UNAVAILABLE', 503);
        if (DlnaConfig.IPV4_PATTERN.test(interfaceAddress) === false) throw new TransferError('INVALID_INTERFACE', 400);
        if (this.receive !== null) throw new TransferError('RECEIVE_RUNNING', 409);

        const devices = await this.dlnaDB.findDevices();
        const allowedSources = TransferPolicy.extractDeviceIPv4Addresses(devices.map(device => device.location));
        if (allowedSources.length === 0) throw new TransferError('NO_ALLOWED_SOURCE', 409);

        const outputDir = await this.pickReceiveDir();
        const receiveId = `rcv-${Date.now().toString(36)}`;
        const port = this.transferConfig.receivePort;
        const result = await this.sidecar.call(
            'startReceive',
            {
                receiveId,
                interface: interfaceAddress,
                port,
                name: 'EPGStation',
                allowedSources: allowedSources as [string, ...string[]],
                outputDir: outputDir.path,
            },
            { timeoutMs: 15 * 1000 },
        );

        this.receive = {
            receiveId,
            interface: interfaceAddress,
            port,
            baseUrl: result.baseUrl,
            outputDir: path.resolve(outputDir.path),
            allowedSourceCount: allowedSources.length,
            startedAt: Date.now(),
        };
        this.log.system.info(`transfer receive started: port: ${port} sources: ${allowedSources.length}`);

        return this.getReceiveStatus() as TransferReceiveStatus;
    }

    public async stopReceive(): Promise<{ stopped: boolean }> {
        const session = this.receive;
        if (session === null) return { stopped: false };

        let stopped = false;
        try {
            const result = await this.sidecar.call(
                'stopReceive',
                { receiveId: session.receiveId },
                { timeoutMs: 15 * 1000 },
            );
            stopped = result.stopped;
        } finally {
            this.receive = null;
        }

        // 受信中の録画は sidecar が取り消す。終わっていないジョブを閉じる (FINALIZE 後は確認待ち)
        for (const jobId of this.receiveJobs.values()) {
            const job = await this.jobDB.findById(jobId);
            if (job === null || isTerminalTransferState(job.state as TransferState)) continue;
            const to: TransferState = job.finalizeSent === true ? 'RECOVERY_REQUIRED' : 'FAILED';
            await this.serialize(jobId, () =>
                this.transitionJob(jobId, to, {
                    message: '受信を停止した',
                    patch: { error: to === 'FAILED' ? 'RECEIVE_STOPPED' : null },
                }).catch(() => null),
            );
        }
        this.receiveJobs.clear();
        this.log.system.info(`transfer receive stopped: ${stopped}`);

        return { stopped };
    }

    public getReceiveStatus(): TransferReceiveStatus | null {
        if (this.receive === null) return null;

        return {
            receiveId: this.receive.receiveId,
            interface: this.receive.interface,
            port: this.receive.port,
            baseUrl: this.receive.baseUrl,
            allowedSourceCount: this.receive.allowedSourceCount,
            startedAt: this.receive.startedAt,
        };
    }

    /**
     * 受信の保存先。録画ディレクトリのうち空きが取れる最初のものを使う
     * @return Promise<RecordedDirInfo>
     */
    private async pickReceiveDir(): Promise<RecordedDirInfo> {
        const dirs = this.configuration.getConfig().recorded;
        if (dirs.length === 0) throw new TransferError('NO_RECORDED_DIR', 409);
        for (const dir of dirs) {
            if ((await DiskSpaceUtil.getAvailable(dir.path)) !== null) return dir;
        }

        return dirs[0];
    }

    // ---------------------------------------------------------------- 実行

    /** 定期の実行待ち。実行可能な QUEUED を機器ごと同時 1 件で開始する */
    private kick(): void {
        if (this.stopped === true) return;
        this.pump().catch(err => this.log.system.error(`transfer pump failed: ${errorCodeOf(err)}`));
    }

    private async pump(): Promise<void> {
        if (this.pumping === true) {
            this.pumpAgain = true;

            return;
        }
        this.pumping = true;
        try {
            do {
                this.pumpAgain = false;
                await this.pumpOnce();
            } while (this.isPumpAgain() === true && this.stopped === false);
        } finally {
            this.pumping = false;
        }
    }

    /** 実行中に依頼が来たかを返す。プロパティを直接読むと、直前の代入で型が false に絞られるため関数で読む */
    private isPumpAgain(): boolean {
        return this.pumpAgain;
    }

    /** 利用者の取消依頼の有無。ctx.cancelRequested を直接読むと await をまたいで型が絞られるため関数で読む */
    private isCancelRequested(ctx: RunContext): boolean {
        return ctx.cancelRequested;
    }

    private async pumpOnce(): Promise<void> {
        if (this.recovering === true || this.stopped === true) return;
        // 無効時は sidecar が無いので実行できない。定期の DB 読みも行わない
        if (this.configuration.getConfig().dlna?.enabled !== true) return;
        const config = this.transferConfig;
        if (this.running.size >= config.maxConcurrent) return;
        if (config.waitWhileRecordingCount > 0) {
            const counts = this.recording.getPowerCounts();
            if (counts.recordingCount >= config.waitWhileRecordingCount) return;
        }

        const busyDevices = new Set([...this.running.values()].map(ctx => ctx.deviceId));
        const queued = await this.jobDB.findByStates(['QUEUED']);
        for (const job of queued) {
            if (this.running.size >= config.maxConcurrent) break;
            if ((job.mode !== 'move' && job.mode !== 'stream') || job.deviceId === null) continue;
            if (this.running.has(job.id) === true || busyDevices.has(job.deviceId) === true) continue;
            busyDevices.add(job.deviceId);
            this.runMove(job.id, 'start').catch(err =>
                this.log.system.error(`transfer run failed: ${errorCodeOf(err)}`),
            );
        }
    }

    /**
     * 1 件の Move (または再開) を実行する。終了時は必ず実行中の登録を外して次を kick する
     * @param jobId: number
     * @param mode: 'start' | 'resume'
     */
    private async runMove(jobId: number, mode: 'start' | 'resume'): Promise<void> {
        const job = await this.jobDB.findById(jobId);
        if (job === null || job.deviceId === null || job.objectId === null) return;

        const transferId =
            mode === 'resume' && job.sidecarTransferId !== null ? job.sidecarTransferId : newTransferId(job);
        const ctx: RunContext = {
            jobId,
            deviceId: job.deviceId,
            transferId,
            mode,
            abort: new AbortController(),
            cancelRequested: false,
            sidecarStarted: false,
            settled: false,
        };
        this.running.set(jobId, ctx);
        this.transferToJob.set(transferId, jobId);
        this.log.system.info(`transfer ${mode}: job: ${jobId} device: ${job.deviceId}`);

        try {
            if (mode === 'start') await this.executeStart(job, ctx);
            else await this.executeResume(job, ctx);
        } catch (err: unknown) {
            await this.handleMoveError(jobId, ctx, err).catch(e =>
                this.log.system.error(`transfer state update failed: ${jobId} ${errorCodeOf(e)}`),
            );
        } finally {
            this.running.delete(jobId);
            // 取消した転送は sidecar の遅れて届く終了通知 (COMPLETED など) を受けるため対応表を残す
            if (!(ctx.cancelRequested === true && ctx.sidecarStarted === true)) this.transferToJob.delete(transferId);
            this.progress.delete(jobId);
            this.kick();
        }
    }

    /** 新規の Move: 容量の確認、保存先の決定、startMove */
    private async executeStart(job: MediaTransferJob, ctx: RunContext): Promise<void> {
        const device = await this.dlnaDB.findDeviceById(job.deviceId as number);
        if (device === null) throw new TransferError('DEVICE_NOT_FOUND', 404);
        if (job.objectId === null) throw new TransferError('ITEM_NOT_FOUND', 404);

        await this.transitionJob(job.id, 'PREPARING', {
            message: '保存先と容量を確認する',
            patch: { startedAt: Date.now(), error: null },
        });
        if (this.isCancelRequested(ctx) === true) throw new TransferError(DLNA_SIDECAR_ERROR_CODE.CANCELLED);

        const probe = await this.sidecar.call(
            'probe',
            { location: device.location, objectId: job.objectId, resourceIndex: job.resourceIndex, timeRange: null },
            { timeoutMs: 30 * 1000, signal: ctx.abort.signal },
        );
        const totalBytes = probe.probe.contentLength ?? (job.totalBytes === null ? null : Number(job.totalBytes));
        const dir = await this.chooseOutputDir(totalBytes);
        const outputPath = path.join(dir.path, TransferPolicy.buildOutputFileName(job.title, job.id, job.attempts));

        if (this.isCancelRequested(ctx) === true) throw new TransferError(DLNA_SIDECAR_ERROR_CODE.CANCELLED);
        // startMove の前に相関 id と保存先を DB へ残す。ここで落ちても再起動後に再転送しないようにするため
        await this.transitionJob(job.id, 'TRANSFERRING', {
            message: `転送を開始する (保存先: ${path.basename(outputPath)})`,
            patch: { totalBytes, outputPath, sidecarTransferId: ctx.transferId, transferredBytes: 0 },
        });
        ctx.sidecarStarted = true;
        if (this.isCancelRequested(ctx) === true) throw new TransferError(DLNA_SIDECAR_ERROR_CODE.CANCELLED);

        if (job.mode === 'stream') {
            // ストリーム保存。Move ではないので、機器の録画もコピー回数も変わらない。許可は作成時に StreamSavePolicy で判定済み
            const saved = await this.sidecar.call(
                'startSave',
                {
                    transferId: ctx.transferId,
                    location: device.location,
                    objectId: job.objectId,
                    resourceIndex: job.resourceIndex,
                    outputPath,
                },
                { signal: ctx.abort.signal },
            );
            ctx.settled = true;
            await this.completeMove(job.id, saved, false);
            return;
        }
        const move = await this.sidecar.call(
            'startMove',
            {
                transferId: ctx.transferId,
                location: device.location,
                objectId: job.objectId,
                resourceIndex: job.resourceIndex,
                outputPath,
                reconnectWithoutAuthentication: false,
                finalizeDelaySec: this.transferConfig.finalizeDelaySec,
            },
            { signal: ctx.abort.signal },
        );
        ctx.settled = true;
        await this.completeMove(job.id, move);
    }

    /** 再起動後の再開: resumeMove で最終化だけを行う (受信し直さない) */
    private async executeResume(job: MediaTransferJob, ctx: RunContext): Promise<void> {
        if (job.sidecarTransferId === null || job.outputPath === null) throw new TransferError('RESUME_NOT_FOUND', 409);
        ctx.sidecarStarted = true;
        const move = await this.sidecar.call(
            'resumeMove',
            { transferId: job.sidecarTransferId, outputPath: job.outputPath },
            { signal: ctx.abort.signal },
        );
        ctx.settled = true;
        await this.completeMove(job.id, move);
    }

    /**
     * sidecar の完了結果を受けて検証と取り込みへ進む
     * @param jobId: number
     * @param move: DlnaMoveResult
     */
    private async completeMove(jobId: number, move: DlnaMoveResult, finalizeSent: boolean = true): Promise<void> {
        const job = await this.serialize(jobId, () =>
            this.transitionJob(jobId, 'VERIFYING', {
                message: '機器の転送が完了した。検証と取り込みを行う',
                patch: {
                    // Move だけが FINALIZE を送る。ストリーム保存は送らない (機器へ何も確定しない)
                    finalizeSent,
                    totalBytes: move.bytes,
                    transferredBytes: move.bytes,
                    sha256: move.sha256,
                    outputPath: move.outputPath,
                },
            }),
        );
        if (job === null) return;
        await this.registerJob(jobId, {
            filePath: move.outputPath,
            expectedBytes: move.bytes,
            expectedSha256: move.sha256,
        });
    }

    /**
     * 登録を裏で行う (HTTP 応答を長く待たせないため)。失敗はログに残し、状態はジョブの行で確かめる
     * @param jobId: number
     * @param expected: { filePath, expectedBytes, expectedSha256 }
     */
    private fireRegister(
        jobId: number,
        expected: { filePath: string; expectedBytes: number | null; expectedSha256: string | null },
    ): void {
        this.registerJob(jobId, expected).catch(err =>
            this.log.system.error(`transfer register task failed: ${jobId} ${errorCodeOf(err)}`),
        );
    }

    /**
     * 保存済みファイルを録画へ登録し、結果でジョブを閉じる (VERIFYING から COMPLETED / FAILED)。
     * 検証と登録は長いのでロックの外で行い、結果の反映だけをロックの中で行う
     * @param jobId: number
     * @param expected: { filePath, expectedBytes, expectedSha256 }
     */
    private async registerJob(
        jobId: number,
        expected: { filePath: string; expectedBytes: number | null; expectedSha256: string | null },
    ): Promise<void> {
        if (this.registeringJobs.has(jobId)) return;
        this.registeringJobs.add(jobId);

        try {
            const job = await this.jobDB.findById(jobId);
            if (job === null || job.state !== 'VERIFYING') return;

            let result: TransferRegistrationResult;
            try {
                result = await this.registrar.register({
                    filePath: expected.filePath,
                    expectedBytes: expected.expectedBytes,
                    expectedSha256: expected.expectedSha256,
                    title: job.title,
                    meta: parseTransferMeta(job.meta),
                });
            } catch (err: unknown) {
                const code = registerErrorCode(err);
                this.log.system.warn(`transfer register failed: job: ${jobId} code: ${code}`);
                await this.serialize(jobId, async () => {
                    const current = await this.jobDB.findById(jobId);
                    if (current?.state !== 'VERIFYING') return;
                    await this.transitionJob(jobId, 'FAILED', {
                        message: `取り込みに失敗: ${code}`,
                        patch: { error: code },
                    });
                }).catch(e => this.log.system.error(`transfer state update failed: ${jobId} ${errorCodeOf(e)}`));

                return;
            }

            await this.serialize(jobId, async () => {
                const current = await this.jobDB.findById(jobId);
                if (current?.state !== 'VERIFYING') return;
                await this.transitionJob(jobId, 'COMPLETED', {
                    message: `録画に登録した (recordedId: ${result.recordedId})`,
                    patch: {
                        recordedId: result.recordedId,
                        sha256: result.sha256,
                        totalBytes: result.bytes,
                        transferredBytes: result.bytes,
                        error: null,
                    },
                });
            });
            // 機器のコピー残数は完了直後には変わらないことがある。完了後に取り直して一覧へ反映する
            this.scheduleCopyCountRefresh(job);
        } finally {
            this.registeringJobs.delete(jobId);
        }
    }

    private isStopped(): boolean {
        return this.stopped;
    }

    /**
     * 完了した Move の元録画について、機器のコピー残数が変わるまで取り直す (TUI の完了後の再確認と同じ考え方)。
     * 機器が更新を遅らせても、最後の Move で録画が消えても、失敗は握り潰さず取り直しの打ち切りとしてログに残す。
     * @param job: MediaTransferJob 完了したジョブ
     */
    private scheduleCopyCountRefresh(job: MediaTransferJob): void {
        const sync = this.dlnaSync;
        const deviceId = job.deviceId;
        const objectId = job.objectId;
        // ストリーム保存は機器のコピー回数を変えないので、取り直さない
        if (
            sync === null ||
            this.stopped === true ||
            deviceId === null ||
            objectId === null ||
            job.mode === 'receive' ||
            job.mode === 'stream'
        )
            return;

        const wait = (attempt: number): void => {
            const timer = setTimeout(() => {
                this.copyCountTimers.delete(timer);
                void run(attempt);
            }, TransferJobManageModel.COPY_COUNT_REFRESH_INTERVAL_MS);
            timer.unref?.();
            this.copyCountTimers.add(timer);
        };
        const run = async (attempt: number): Promise<void> => {
            if (this.stopped === true) return;
            let changed = false;
            try {
                changed = (await sync.refreshItem(deviceId, objectId)).changed;
            } catch (err: unknown) {
                this.log.system.warn(`transfer copy count refresh failed: job: ${job.id} ${errorCodeOf(err)}`);
            }
            // await の間に stop() された場合は、取り直しを続けない (型の絞り込みを避けるためメソッドで読む)
            if (this.isStopped() === true) return;
            if (changed === true) {
                this.log.system.info(`transfer copy count updated: job: ${job.id} attempts: ${attempt}`);
            } else if (attempt >= TransferJobManageModel.COPY_COUNT_REFRESH_MAX_ATTEMPTS) {
                this.log.system.info(`transfer copy count unchanged: job: ${job.id} attempts: ${attempt}`);
            } else {
                wait(attempt + 1);
            }
        };
        wait(1);
    }

    /**
     * 実行中の失敗を状態へ反映する。FINALIZE 送信後は完了不明として確認待ちにする
     * @param jobId: number
     * @param ctx: RunContext
     * @param err: unknown
     */
    private async handleMoveError(jobId: number, ctx: RunContext, err: unknown): Promise<void> {
        await this.serialize(jobId, async () => {
            const job = await this.jobDB.findById(jobId);
            if (job === null) return;
            // 終了済みのジョブは終了処理の結果を尊重する
            if (isTerminalTransferState(job.state as TransferState) === true) return;

            let code = errorCodeOf(err);
            if (ctx.mode === 'resume' && code === 'NOT_FOUND') code = 'RESUME_NOT_FOUND';
            const sidecarFinalizeSent = err instanceof DlnaSidecarError && err.data?.finalizeSent === true;
            const finalizeSent = job.finalizeSent === true || sidecarFinalizeSent;
            const cancelled =
                ctx.cancelRequested === true || code === DLNA_SIDECAR_ERROR_CODE.CANCELLED || code === 'CANCELLED';

            const state = job.state as TransferState;
            if (finalizeSent === true || state === 'VERIFYING' || state === 'FINALIZING') {
                await this.transitionJob(jobId, 'RECOVERY_REQUIRED', {
                    message: `完了を確認できない (FINALIZE 送信後に中断: ${code})。機器のコピー回数を確認してから手動解決する`,
                    patch: { finalizeSent: true, error: code },
                });
                // 確認待ちからの再開が失敗した場合は状態が変わらないため、遷移のイベントが残らない。失敗を記録する
                if (state === 'RECOVERY_REQUIRED') {
                    await this.jobDB.addEvent(jobId, {
                        state,
                        message: `再開に失敗した (${code})。機器のコピー回数を確認してから手動解決する`,
                        at: Date.now(),
                    });
                }
            } else if (cancelled === true) {
                await this.transitionJob(jobId, 'CANCELLED', { message: '取り消した', patch: { error: null } });
            } else {
                await this.transitionJob(jobId, 'FAILED', { message: `転送に失敗: ${code}`, patch: { error: code } });
            }
            this.log.system.info(`transfer ended: job: ${jobId} state: ${String(job.state)} code: ${code}`);
        });
    }

    /**
     * 録画保存先を選ぶ。予想サイズに足りない候補は振り替え、どこも足りなければ失敗
     * @param totalBytes: number | null
     * @return Promise<RecordedDirInfo>
     */
    private async chooseOutputDir(totalBytes: number | null): Promise<RecordedDirInfo> {
        const config = this.configuration.getConfig();
        const candidates = await this.buildCandidates(config.recorded);
        const margin = resolveStorageFallbackConfig(config.recording).marginBytes;
        const selected = selectRecordedDir(candidates, (totalBytes ?? 0) + margin);
        if (selected === null) throw new TransferError('NO_RECORDED_DIR', 409);
        if (selected.reason === 'insufficient') throw new TransferError('INSUFFICIENT_SPACE', 409);

        return selected.dir;
    }

    /**
     * 録画保存先の候補と空き容量を並べる (config.recorded の順)
     * @param dirs: RecordedDirInfo[]
     * @return Promise<DirCandidate[]>
     */
    private async buildCandidates(dirs: RecordedDirInfo[]): Promise<DirCandidate[]> {
        const candidates: DirCandidate[] = [];
        for (const dir of dirs) {
            candidates.push({ dir, freeBytes: await DiskSpaceUtil.getAvailable(dir.path) });
        }

        return candidates;
    }

    // ---------------------------------------------------------------- sidecar の通知

    /** sidecar の転送通知。転送 id で対象を判別する (受信は receiveId と同じ id) */
    private readonly onSidecarEvent = (notification: DlnaTransferEvent): void => {
        if (this.receive !== null && notification.transferId === this.receive.receiveId) {
            this.applyReceiveEvent(notification).catch(err =>
                this.log.system.error(`transfer receive event failed: ${errorCodeOf(err)}`),
            );

            return;
        }
        const jobId = this.transferToJob.get(notification.transferId);
        if (jobId === undefined) return;
        this.applyMoveEvent(jobId, notification).catch(err =>
            this.log.system.error(`transfer event failed: ${jobId} ${errorCodeOf(err)}`),
        );
    };

    private async applyMoveEvent(jobId: number, notification: DlnaTransferEvent): Promise<void> {
        await this.serialize(jobId, async () => {
            const job = await this.jobDB.findById(jobId);
            if (job === null) return;
            const now = Date.now();
            const sample = this.sampleFor(jobId, notification.bytes, now);

            const flipFinalize = notification.finalizeSent === true && job.finalizeSent !== true;
            if (flipFinalize === true) {
                // FINALIZE の反転は即時に書く。落ちたときに「送ったかどうか」を失わないため
                await this.jobDB.updateJob(jobId, { finalizeSent: true, updatedAt: now });
                await this.jobDB.addEvent(jobId, {
                    state: job.state as TransferState,
                    message: 'FINALIZE を送信した (取消不可)',
                    at: now,
                });
            }
            if (flipFinalize === true || now - sample.dbAt >= TransferJobManageModel.DB_PROGRESS_INTERVAL_MS) {
                sample.dbAt = now;
                await this.jobDB.updateJob(jobId, {
                    transferredBytes: notification.bytes,
                    ...(notification.total !== null ? { totalBytes: notification.total } : {}),
                    updatedAt: now,
                });
            }

            const state = job.state as TransferState;
            if (notification.state === 'FINALIZING' && state === 'TRANSFERRING') {
                await this.transitionJob(jobId, 'FINALIZING', { message: '機器が最終化している' });
            }
            if (notification.state === 'COMPLETED' && state === 'CANCELLED') {
                // 取消を依頼したが、機器はすでに完了していた (FINALIZE 送信後で cancel が効かなかった)。確認待ちにする
                await this.transitionJob(jobId, 'RECOVERY_REQUIRED', {
                    message: '取消の後に機器が完了を通知した。ファイルを確認して手動解決する',
                    patch: {
                        finalizeSent: true,
                        outputPath: notification.path ?? job.outputPath,
                        sha256: notification.sha256 ?? job.sha256,
                        transferredBytes: notification.bytes,
                    },
                });
            }
            if (isTerminalTransferState(notification.state as TransferState)) {
                this.transferToJob.delete(notification.transferId);
            }
            this.pushProgressIfDue(jobId, sample, job.totalBytes, state, notification.total);
        });
    }

    private async applyReceiveEvent(notification: DlnaTransferEvent): Promise<void> {
        const transferId = notification.transferId;
        const now = Date.now();
        let jobId = this.receiveJobs.get(transferId);
        let job = jobId === undefined ? null : await this.jobDB.findById(jobId);

        const notificationIsTerminal = isTerminalTransferState(notification.state as TransferState);
        if (job === null || isTerminalTransferState(job.state as TransferState)) {
            // 終了したジョブへの重複した終了通知は無視する。
            // それ以外 (受信中のジョブが無い、または 2 件目以降の録画) は新しいジョブとして扱う。
            // 完了通知が先に届いた場合も、受信セッションが生きている限り取り込みまで進める
            if (job !== null && notificationIsTerminal === true) return;
            const initial: TransferState = notification.state === 'TRANSFERRING' ? 'TRANSFERRING' : 'PREPARING';
            const created = await this.jobDB.insertJobIfNoUnfinished(
                Object.assign(new MediaTransferJob(), {
                    deviceId: null,
                    objectId: null,
                    resourceIndex: null,
                    title: `ダビング受信 ${new Date(now).toISOString()}`,
                    mode: 'receive' as TransferMode,
                    state: initial,
                    totalBytes: notification.total,
                    transferredBytes: notification.bytes,
                    outputPath: null,
                    sha256: null,
                    sidecarTransferId: transferId,
                    finalizeSent: notification.finalizeSent === true,
                    protectionBefore: null,
                    protectionAfter: null,
                    meta: null,
                    error: null,
                    recordedId: null,
                    attempts: 1,
                    createdAt: now,
                    updatedAt: now,
                    startedAt: now,
                    finishedAt: null,
                }),
                { state: initial, message: 'ダビング受信を開始した', at: now },
            );
            jobId = created.id;
            this.receiveJobs.set(transferId, jobId);
            job = created;
        }

        const id = jobId as number;
        await this.serialize(id, async () => {
            const current = await this.jobDB.findById(id);
            if (current === null) return;
            const state = current.state as TransferState;
            await this.jobDB.updateJob(id, {
                transferredBytes: notification.bytes,
                ...(notification.total !== null ? { totalBytes: notification.total } : {}),
                ...(notification.finalizeSent === true ? { finalizeSent: true } : {}),
                updatedAt: Date.now(),
            });
            if (notification.state === 'TRANSFERRING' && state === 'PREPARING') {
                await this.transitionJob(id, 'TRANSFERRING', { message: '受信中' });
            } else if (notification.state === 'FINALIZING' && state === 'TRANSFERRING') {
                await this.transitionJob(id, 'FINALIZING', { message: '最終化中' });
            } else if (notification.state === 'CANCELLED' && state !== 'RECOVERY_REQUIRED') {
                await this.transitionJob(id, 'CANCELLED', { message: '受信を取り消した' });
            } else if (notification.state === 'FAILED') {
                const to: TransferState =
                    notification.finalizeSent === true || current.finalizeSent === true
                        ? 'RECOVERY_REQUIRED'
                        : 'FAILED';
                await this.transitionJob(id, to, {
                    message: `受信に失敗: ${notification.error?.code ?? 'unknown'}`,
                    patch: { error: notification.error?.code ?? 'RECEIVE_FAILED' },
                });
            } else if (notification.state === 'COMPLETED' && state !== 'CANCELLED' && state !== 'RECOVERY_REQUIRED') {
                // 完了通知が TRANSFERRING の通知より先に届いた場合も、受信中を経由して確認へ進める
                if (state === 'PREPARING') await this.transitionJob(id, 'TRANSFERRING', { message: '受信中' });
                await this.transitionJob(id, 'VERIFYING', {
                    message: '受信が完了した。検証と取り込みを行う',
                    patch: { outputPath: notification.path ?? null, sha256: notification.sha256 ?? null },
                });
                this.fireRegister(id, {
                    filePath: notification.path ?? '',
                    expectedBytes: notification.bytes,
                    expectedSha256: notification.sha256 ?? null,
                });
            }
            this.pushProgressIfDue(
                id,
                this.sampleFor(id, notification.bytes, now),
                notification.total,
                state,
                notification.total,
            );
        });
    }

    // ---------------------------------------------------------------- 起動時の復旧

    /**
     * 再起動後の未完了ジョブを、機器へ二重に送らない形で片付ける。
     * 再開 (resumeMove) は sidecar の起動を待ってから行う。
     */
    private async recoverOnStartup(): Promise<void> {
        const jobs = await this.jobDB.findByStates([...UNFINISHED_TRANSFER_STATES]);
        for (const job of jobs) {
            const action = TransferPolicy.planRecovery({
                mode: job.mode as TransferMode,
                state: job.state as TransferState,
                finalizeSent: job.finalizeSent === true,
                sidecarTransferId: job.sidecarTransferId,
            });
            this.log.system.info(`transfer recovery: job: ${job.id} state: ${job.state} action: ${action}`);
            if (action === 'requeue') {
                if (job.state === 'PREPARING') {
                    await this.serialize(job.id, () =>
                        this.transitionJob(job.id, 'QUEUED', { message: '再起動のため実行待ちに戻した' }),
                    );
                }
            } else if (action === 'resume') {
                const ready = await this.waitForSidecar(TransferJobManageModel.SIDECAR_WAIT_MS);
                if (ready === false) {
                    await this.serialize(job.id, () =>
                        this.transitionJob(job.id, 'RECOVERY_REQUIRED', {
                            message:
                                '再起動後に sidecar を起動できず再開できない。機器のコピー回数を確認してから手動解決する',
                            patch: { error: 'SIDECAR_UNAVAILABLE' },
                        }),
                    );
                } else {
                    await this.runMove(job.id, 'resume');
                }
            } else if (action === 'recovery') {
                await this.serialize(job.id, () =>
                    this.transitionJob(job.id, 'RECOVERY_REQUIRED', {
                        message: '再起動により完了を確認できない。機器のコピー回数を確認してから手動解決する',
                    }),
                );
            } else if (action === 'fail') {
                await this.serialize(job.id, () =>
                    this.transitionJob(job.id, 'FAILED', {
                        message: '再起動により受信が中断した',
                        patch: { error: 'RECEIVE_INTERRUPTED' },
                    }),
                );
            }
        }
    }

    /**
     * sidecar が動くまで待つ
     * @param timeoutMs: number
     * @return Promise<boolean>
     */
    private async waitForSidecar(timeoutMs: number): Promise<boolean> {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline && this.stopped === false) {
            if (this.sidecar.isRunning() === true) return true;
            await new Promise(resolve => setTimeout(resolve, 1000));
        }

        return this.sidecar.isRunning() === true;
    }

    // ---------------------------------------------------------------- 状態遷移・補助

    /**
     * 状態を遷移させ、履歴と進捗通知を残す。遷移表に無ければ例外。
     * 呼び出し側は serialize の内側で使うこと (同じジョブへの並行更新を避けるため)
     * @param jobId: number
     * @param to: TransferState
     * @param option: message・更新する列
     * @return Promise<MediaTransferJob | null> 対象が無ければ null
     */
    private async transitionJob(
        jobId: number,
        to: TransferState,
        option: { message?: string | null; patch?: Partial<MediaTransferJob> } = {},
    ): Promise<MediaTransferJob | null> {
        const current = await this.jobDB.findById(jobId);
        if (current === null) return null;
        const from = current.state as TransferState;
        const now = Date.now();
        const patch: Partial<MediaTransferJob> = { ...(option.patch ?? {}), updatedAt: now };

        if (from === to) {
            await this.jobDB.updateJob(jobId, patch);

            return current;
        }

        assertTransferTransition(from, to);
        const values: Partial<MediaTransferJob> = { ...patch, state: to };
        if (
            isTerminalTransferState(to) === true &&
            (option.patch === undefined || 'finishedAt' in option.patch === false)
        ) {
            values.finishedAt = now;
        }
        await this.jobDB.updateJob(jobId, values);
        await this.jobDB.addEvent(jobId, { state: to, message: option.message ?? null, at: now });
        this.log.system.info(`transfer state: job: ${jobId} ${from} -> ${to}`);

        const next = Object.assign(current, values);
        this.pushProgressIfDue(
            jobId,
            this.sampleFor(jobId, Number(next.transferredBytes), now),
            next.totalBytes,
            to,
            null,
            true,
        );
        // 終了したジョブの進捗サンプルは残さない
        if (isTerminalTransferState(to) === true) this.progress.delete(jobId);

        return next;
    }

    /** 機器のジョブ単位の直列化。同じジョブの状態更新が互いに追い越さないようにする */
    private serialize<T>(jobId: number, fn: () => Promise<T>): Promise<T> {
        const prev = this.queues.get(jobId) ?? Promise.resolve();
        const next = prev.catch(() => undefined).then(fn);
        const tail = next.catch(() => undefined);
        this.queues.set(jobId, tail);
        tail.then(() => {
            if (this.queues.get(jobId) === tail) this.queues.delete(jobId);
        });

        return next;
    }

    private sampleFor(jobId: number, bytes: number, now: number): ProgressSample {
        const prev = this.progress.get(jobId);
        if (prev === undefined) {
            const sample: ProgressSample = { bytes, at: now, bytesPerSec: 0, pushedAt: 0, dbAt: 0 };
            this.progress.set(jobId, sample);

            return sample;
        }
        const bytesPerSec = TransferPolicy.calcBytesPerSec(prev.bytes, prev.at, bytes, now);
        prev.bytes = bytes;
        prev.at = now;
        if (bytesPerSec > 0) prev.bytesPerSec = bytesPerSec;

        return prev;
    }

    /**
     * 進捗を Socket.IO へ送る。状態の変化は即時、進捗は 1 秒に 1 回まで
     * @param jobId: number
     * @param sample: ProgressSample
     * @param totalBytes: number | null
     * @param state: TransferState
     * @param reportedTotal: number | null sidecar の総量 (あれば優先)
     * @param force?: boolean 状態変化を即時に送る
     */
    private pushProgressIfDue(
        jobId: number,
        sample: ProgressSample,
        totalBytes: number | null | undefined,
        state: TransferState,
        reportedTotal: number | null,
        force: boolean = false,
    ): void {
        const now = Date.now();
        if (force === false && now - sample.pushedAt < TransferJobManageModel.PUSH_PROGRESS_INTERVAL_MS) return;
        sample.pushedAt = now;
        const total = reportedTotal ?? (totalBytes === null || totalBytes === undefined ? null : Number(totalBytes));
        const event: TransferProgressEvent = {
            id: jobId,
            state,
            transferredBytes: sample.bytes,
            totalBytes: total,
            bytesPerSec: sample.bytesPerSec,
        };
        try {
            this.ipc.notifyTransferProgressClient(event);
        } catch (err: unknown) {
            this.log.system.debug(`transfer progress notify failed: ${errorCodeOf(err)}`);
        }
    }

    private async requireJob(jobId: number): Promise<MediaTransferJob> {
        const job = await this.jobDB.findById(jobId);
        if (job === null) throw new TransferError('TRANSFER_NOT_FOUND', 404);

        return job;
    }
}

/**
 * 転送 id を作る。sidecar の同時 1 件・再開情報との対応に使うため、ジョブ・試行・時刻で一意にする
 * @param job: MediaTransferJob
 * @return string
 */
const newTransferId = (job: MediaTransferJob): string => {
    return `job-${job.id}-a${job.attempts}-${Date.now().toString(36)}`;
};

/**
 * 例外から安全なコードを取り出す。秘密を含みうる message は使わない
 * @param err: unknown
 * @return string
 */
const errorCodeOf = (err: unknown): string => {
    if (err instanceof TransferError) return err.code;
    if (err instanceof DlnaSidecarError) return err.code;

    return 'TRANSFER_FAILED';
};

/**
 * 取り込み段階の失敗コード。登録処理の既知のコードはそのまま、それ以外は REGISTER_FAILED
 * @param err: unknown
 * @return string
 */
const registerErrorCode = (err: unknown): string => {
    if (err instanceof TransferError) return err.code;

    return 'REGISTER_FAILED';
};

/**
 * JSON 文字列をオブジェクトとして読む。壊れていれば空オブジェクト
 * @param json: string
 * @return Record<string, unknown>
 */
const parseJsonRecord = (json: string): Record<string, unknown> => {
    try {
        const value = JSON.parse(json) as unknown;

        return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
    } catch {
        return {};
    }
};

/**
 * 解決対象の resource の既知の総量 (DB のキャッシュ) を返す
 * @param resourcesJson: string
 * @param resourceIndex: number | null null は原本 (isOriginal) か先頭
 * @return number | null
 */
const cachedSizeOf = (resourcesJson: string, resourceIndex: number | null): number | null => {
    let resources: Array<{ index?: number; isOriginal?: boolean | null; sizeBytes?: number | null }> = [];
    try {
        const value = JSON.parse(resourcesJson) as unknown;
        if (Array.isArray(value) === true) resources = value as typeof resources;
    } catch {
        return null;
    }
    const picked =
        resourceIndex !== null
            ? resources.find(resource => resource.index === resourceIndex)
            : (resources.find(resource => resource.isOriginal === true) ?? resources[0]);

    return typeof picked?.sizeBytes === 'number' ? picked.sizeBytes : null;
};

/**
 * ストリーム保存の判定 (StreamSavePolicy.canSaveStream) に渡す入力を、保存済みの録画情報から作る。
 * 保存する版は、番号の指定があればそれ、無ければ原本画質で移動専用でない版 (無ければ先頭)。版が見つからないときは、
 * 保護されている・原本画質の証拠が無い扱いにして、許可されないようにする (確かめられないものは許可しない)。
 * @param resourcesJson: string 版の一覧 (JSON)
 * @param resourceIndex: number | null 版の番号。null は自動
 * @param metadata: Record<string, unknown> 録画のメタデータ (isProtected / moveSupport)
 * @return StreamSavePolicy.Input
 */
const streamSaveInputOf = (
    resourcesJson: string,
    resourceIndex: number | null,
    metadata: Record<string, unknown>,
): StreamSavePolicy.Input => {
    let resources: Array<{
        index?: number;
        isDtcp?: boolean;
        isOriginal?: boolean | null;
        isMoveOnly?: boolean | null;
    }> = [];
    try {
        const value = JSON.parse(resourcesJson) as unknown;
        if (Array.isArray(value) === true) resources = value as typeof resources;
    } catch {
        resources = [];
    }
    const picked =
        resourceIndex !== null
            ? resources.find(resource => resource.index === resourceIndex)
            : (resources.find(resource => resource.isOriginal === true && resource.isMoveOnly !== true) ??
              resources[0]);

    return {
        // 版が見つからないときは、保護ありとして扱う (確かめられないものは許可しない)
        isDtcp: picked === undefined ? true : picked.isDtcp === true,
        isRecordingProtected: metadata.isProtected === true,
        isOriginal: picked?.isOriginal ?? null,
        isMoveOnly: picked?.isMoveOnly ?? null,
        moveSupport: TransferPolicy.readMoveSupportStatus(metadata.moveSupport),
    };
};
