import * as http from 'http';
import IRecordingStreamCreator from './IRecordingStreamCreator';
import RecordingSink from './RecordingSink';
import {
    decideRecordingStreamEnd,
    FIRST_DATA_TIMEOUT_MS,
    getConfiguredReconnectDelayMs,
    getSharedReconnectJitterSample,
    RecordingReconnectConfig,
    getRecordingReconnectBackoffMs,
    MAX_GAPS,
    RecordingStreamEndDecision,
    STABLE_MS,
} from './RecordingStreamEndPolicy';
import TsReceptionQualityMonitor from './TsReceptionQualityMonitor';
import TsPacketFramer from './TsPacketFramer';
import { waitForRecordingOpen } from './RecordingOpenDeadline';
import { ResumeEventIdentity } from './SegmentedResumePolicy';
import TsServiceIdentityGate from './TsServiceIdentityGate';
import { DEFAULT_BACKEND_ID } from '../../backend/IBackendProvider';
import Reserve from '../../../db/entities/Reserve';
import telemetry from '../../observability/Telemetry';

/** 初回データ時点で分かる上流の情報 (バックエンドと切替理由) */
export interface RecordingFirstDataInfo {
    backendId: string | null;
    /** 切替理由 (前の上流の終了理由と、同じ取得での候補失敗を `; ` で連結)。切替が無ければ null */
    failoverReason: string | null;
}

export interface RecordingUpstreamSessionOptions {
    creator: IRecordingStreamCreator;
    reserve: Reserve | (() => Reserve);
    sink: RecordingSink;
    deadline: () => number;
    managedEnd: boolean;
    reconnectEnabled: boolean;
    isCurrent: () => boolean;
    boundaryDecided: () => boolean;
    onAttemptStart: (offset: number) => Promise<void>;
    onAttemptEnd: (reason: string | null, error?: Error) => Promise<void>;
    onChunk: (chunk: Buffer) => void;
    onFirstData: (stream: http.IncomingMessage, info: RecordingFirstDataInfo) => Promise<void>;
    onStartError: (error: Error) => void;
    onReconnectState: (reconnecting: boolean) => void;
    onGapStart: (reason: string) => void;
    onGapEnd: () => void;
    onWriteError: (error: Error) => void;
    recoverWriteError?: (error: Error) => Promise<RecordingSink | null>;
    onReconnectError: (error: Error, attempt: number) => void;
    preserveRawBytes?: boolean;
    reconnectConfig?: RecordingReconnectConfig;
    sharedUpstream?: boolean;
    requireServiceIdentity?: boolean;
    requireEventIdentity?: ResumeEventIdentity;
}

interface StreamEnd {
    error?: Error;
}

/** 上流接続、TS packet framing、背圧、録画中再接続を管理する。 */
export default class RecordingUpstreamSession {
    private readonly options: RecordingUpstreamSessionOptions;
    private stopped = false;
    private readonly claimedWriteErrors = new WeakMap<Error, RecordingSink>();
    private interruptWrite: ((error: Error) => void) | null = null;

    public notifyStorageFailure(error: Error, sink: RecordingSink = this.options.sink): boolean {
        // The same writer failure can be observed synchronously by write() and later as an
        // async stream event. Once this session owns it, the outer recorder must not start
        // a second finalization while the first recovery is awaiting confirmed file close.
        if (this.claimedWriteErrors.get(error) === sink) return true;
        if (sink !== this.options.sink) return false;
        if (this.interruptWrite === null || this.stopped) return false;
        this.interruptWrite(error);
        return true;
    }

    public isStopped(): boolean {
        return this.stopped;
    }
    private currentStream: http.IncomingMessage | null = null;
    private reconnectAbort: AbortController | null = null;
    private reconnectAttempt = 0;
    private gapCount = 0;
    private lastQualityReconnectAt = 0;
    private stableTimer: NodeJS.Timeout | null = null;
    /** 直近に書き込みを行った上流のバックエンド */
    private lastBackendId: string | null = null;
    /** 直近の上流が切れた理由 (切替の理由に使う) */
    private lastEndReason: string | null = null;
    /** 次に開く上流がバックエンドを切り替えたもので、PAT/PMT がそろうまで書かない門 */
    private pendingSwitch: { gate: TsServiceIdentityGate; reason: string | null } | null = null;

    constructor(options: RecordingUpstreamSessionOptions) {
        this.options = options;
    }

    /** 初回接続を引き継ぎ、終了または停止まで上流を管理する。 */
    public async run(
        initialStream: http.IncomingMessage,
        initialChunks: Buffer[] = [],
    ): Promise<RecordingStreamEndDecision> {
        let source: http.IncomingMessage | null = initialStream;
        let chunks = initialChunks;
        this.noteBackend(initialStream);
        while (!this.stopped && this.options.isCurrent()) {
            if (source === null) {
                this.options.onReconnectState(true);
                const deadline = this.options.deadline();
                const backoffIndex = Math.max(0, this.reconnectAttempt - 1);
                const reserve =
                    typeof this.options.reserve === 'function' ? this.options.reserve() : this.options.reserve;
                const jitter =
                    this.options.sharedUpstream === true
                        ? getSharedReconnectJitterSample(reserve.channelId, backoffIndex)
                        : Math.random();
                const waitMs = Math.min(
                    this.options.reconnectConfig
                        ? getConfiguredReconnectDelayMs(backoffIndex, this.options.reconnectConfig, jitter)
                        : getRecordingReconnectBackoffMs(backoffIndex),
                    deadline - Date.now(),
                );
                if (waitMs <= 0) return 'scheduled-end';
                await this.delay(waitMs);
                if (this.stopped || !this.options.isCurrent()) return 'canceled';
                if (Date.now() >= this.options.deadline()) return 'scheduled-end';

                const controller = new AbortController();
                this.reconnectAbort = controller;
                await this.options.onAttemptStart(this.options.sink.getBytesWritten());
                telemetry.reconnect();
                let deadlineExpired = false;
                const checkDeadline = (): void => {
                    if (Date.now() >= this.options.deadline()) {
                        deadlineExpired = true;
                        controller.abort();
                    } else if (this.stopped || !this.options.isCurrent()) controller.abort();
                };
                // 予約追従で期限が変わるため、固定タイマーではなく最新期限を確認する。
                const deadlineTimer = setInterval(checkDeadline, 100);
                try {
                    checkDeadline();
                    if (controller.signal.aborted) throw new Error('Recording reconnect aborted');
                    const reserve =
                        typeof this.options.reserve === 'function' ? this.options.reserve() : this.options.reserve;
                    source = await waitForRecordingOpen(
                        this.options.creator.reconnect(reserve, controller.signal),
                        null,
                        controller.signal,
                        late => this.options.creator.closeStream(late, 'obsolete'),
                    );
                    checkDeadline();
                    if (deadlineExpired) {
                        this.options.creator.closeStream(source, 'scheduled-end');
                        await this.options.onAttemptEnd('scheduled-end');
                        return 'scheduled-end';
                    }
                    if (this.stopped || !this.options.isCurrent()) {
                        this.options.creator.closeStream(source, 'canceled');
                        await this.options.onAttemptEnd('canceled');
                        return 'canceled';
                    }
                    this.currentStream = source;
                    this.reconnectAbort = null;
                    this.noteBackend(source);
                } catch (error) {
                    const err = error instanceof Error ? error : new Error(String(error));
                    if (deadlineExpired) {
                        await this.options.onAttemptEnd('scheduled-end');
                        return 'scheduled-end';
                    }
                    if (this.stopped || !this.options.isCurrent()) {
                        await this.options.onAttemptEnd('canceled');
                        return 'canceled';
                    }
                    await this.options.onAttemptEnd(null, err);
                    this.reconnectAttempt++;
                    this.gapCount++;
                    if (this.shouldLogReconnect()) this.options.onReconnectError(err, this.reconnectAttempt);
                    if (this.gapCount >= (this.options.reconnectConfig?.gapLimit ?? MAX_GAPS)) return 'reconnect';
                    continue;
                } finally {
                    clearInterval(deadlineTimer);
                    if (this.reconnectAbort === controller) this.reconnectAbort = null;
                }
                chunks = [];
            }

            const result = await this.consume(source, chunks);
            source = null;
            chunks = [];
            this.currentStream = null;
            const closeReason = this.options.creator.getCloseReason(result.stream);
            await this.options.onAttemptEnd(closeReason, result.error);
            if (this.stopped) return 'canceled';
            if (closeReason === 'write-error' && result.error !== undefined && this.options.recoverWriteError) {
                if (this.stableTimer !== null) clearTimeout(this.stableTimer);
                this.stableTimer = null;
                const replacement = await this.options.recoverWriteError(result.error);
                if (this.stopped || !this.options.isCurrent()) return 'canceled';
                if (replacement === null) {
                    this.options.onWriteError(result.error);
                    return 'failed';
                }
                this.options.sink = replacement;
                this.lastEndReason = 'storage-segment-switch';
                this.options.onGapStart(this.lastEndReason);
                this.options.onReconnectState(true);
                this.reconnectAttempt++;
                this.gapCount++;
                continue;
            }

            const decision = decideRecordingStreamEnd({
                closeReason,
                hasError: result.error !== undefined,
                now: Date.now(),
                deadline: this.options.deadline(),
                managedEnd: this.options.managedEnd,
                isCurrent: this.options.isCurrent(),
                boundaryDecided: this.options.boundaryDecided(),
                reconnectEnabled: this.options.reconnectEnabled,
            });
            if (this.stableTimer !== null) clearTimeout(this.stableTimer);
            this.stableTimer = null;
            if (decision !== 'reconnect' || this.gapCount >= (this.options.reconnectConfig?.gapLimit ?? MAX_GAPS))
                return decision;
            const reason =
                (result.error as NodeJS.ErrnoException | undefined)?.code ?? (result.error ? 'error' : 'upstream-eof');
            this.lastEndReason = String(reason);
            this.options.onGapStart(String(reason));
            this.options.onReconnectState(true);
            this.reconnectAttempt++;
            this.gapCount++;
        }
        return 'ignore';
    }

    /** 再接続待機と接続中処理を止める。 */
    public stop(reason: Exclude<IRecordingStreamCreator.CloseReason, null> = 'canceled'): void {
        this.stopped = true;
        if (this.stableTimer !== null) clearTimeout(this.stableTimer);
        this.reconnectAbort?.abort();
        if (this.currentStream !== null) this.options.creator.closeStream(this.currentStream, reason);
    }

    /**
     * 再接続で開いた上流のバックエンドを記録する。前回と違うバックエンドなら、PAT/PMT がそろうまで書かない門を用意する
     * @param source: http.IncomingMessage
     */
    private noteBackend(source: http.IncomingMessage): void {
        const backend = this.options.creator.getStreamBackend?.(source) ?? null;
        if (backend === null) return;
        const changed =
            this.lastBackendId === null
                ? backend.backendId !== DEFAULT_BACKEND_ID
                : backend.backendId !== this.lastBackendId;
        if (changed) {
            const reserve = typeof this.options.reserve === 'function' ? this.options.reserve() : this.options.reserve;
            this.pendingSwitch = {
                gate: new TsServiceIdentityGate(reserve.channelId, this.options.requireEventIdentity),
                reason:
                    this.lastBackendId === null
                        ? null
                        : `${this.lastBackendId}: ${this.lastEndReason ?? 'upstream-eof'}`,
            };
        }
        // lastBackendId は実際に検証済みデータを受けた場合だけ更新する。
    }

    private consume(
        source: http.IncomingMessage,
        initialChunks: Buffer[],
    ): Promise<{ stream: http.IncomingMessage; error?: Error }> {
        this.currentStream = source;
        const framer = new TsPacketFramer();
        const qualityThreshold = this.options.reconnectConfig?.qualityErrorPercent ?? 0;
        const quality =
            qualityThreshold > 0 &&
            this.options.managedEnd &&
            this.options.reconnectEnabled &&
            this.options.preserveRawBytes !== true
                ? new TsReceptionQualityMonitor(qualityThreshold)
                : null;
        // 切替直後の上流だけ門を通す (初回接続・通常の再接続は従来どおり)。再接続は initialChunks を持たない
        const reserve = typeof this.options.reserve === 'function' ? this.options.reserve() : this.options.reserve;
        let gate: TsServiceIdentityGate | null =
            this.pendingSwitch?.gate ??
            (this.options.requireServiceIdentity === true || this.options.requireEventIdentity !== undefined
                ? new TsServiceIdentityGate(reserve.channelId, this.options.requireEventIdentity)
                : null);
        const switchReason = this.pendingSwitch?.reason ?? null;
        this.pendingSwitch = null;
        const backend = this.options.creator.getStreamBackend?.(source) ?? null;
        const firstDataInfo = (): RecordingFirstDataInfo => ({
            backendId: backend?.backendId ?? null,
            failoverReason: joinFailoverReasons([switchReason, backend?.failoverReason ?? null]),
        });
        let firstData = gate === null && initialChunks.length > 0;
        let settled = false;
        let firstDataPending = false;
        let deferredEnd: StreamEnd | null = null;
        let backpressured = false;
        let writeInterrupted = false;
        let qualityPending = false;
        let dataTimeout: NodeJS.Timeout | null = null;
        let silenceTimer: NodeJS.Timeout | null = null;
        let pressureTimer: NodeJS.Timeout | null = null;

        return new Promise(resolve => {
            const cleanup = (): void => {
                if (dataTimeout !== null) clearTimeout(dataTimeout);
                clearWatchdogs();
                source.removeListener('data', onData);
                source.removeListener('end', onEnd);
                source.removeListener('close', onClose);
                source.removeListener('error', onError);
                this.options.sink.removeDrainListener(onDrain);
                if (this.interruptWrite === failWrite) this.interruptWrite = null;
            };
            const finish = (result: StreamEnd = {}): void => {
                if (settled) return;
                if (firstDataPending) {
                    deferredEnd ??= result;
                    return;
                }
                settled = true;
                framer.reset();
                cleanup();
                if (gate !== null && result.error === undefined && !this.stopped) {
                    result = {
                        error: Object.assign(new Error('Backup TS identity was not verified'), {
                            code: 'BACKEND_IDENTITY_UNVERIFIED',
                        }),
                    };
                }
                resolve({ stream: source, ...result });
            };
            const clearWatchdogs = (): void => {
                if (silenceTimer !== null) clearTimeout(silenceTimer);
                if (pressureTimer !== null) clearTimeout(pressureTimer);
                silenceTimer = pressureTimer = null;
            };
            const armSilence = (): void => {
                if (silenceTimer !== null) clearTimeout(silenceTimer);
                silenceTimer = null;
                const ms = this.options.reconnectConfig?.silenceTimeoutMs ?? 0;
                if (ms <= 0 || settled || this.stopped || firstDataPending || backpressured || !firstData) return;
                silenceTimer = setTimeout(() => {
                    if (settled || this.stopped || !this.options.isCurrent()) return;
                    this.options.creator.markClose?.(source, 'reconnect-no-data');
                    finish({
                        error: Object.assign(new Error('Recording stream silent'), { code: 'STREAM_SILENCE_TIMEOUT' }),
                    });
                    this.options.creator.closeStream(source, 'reconnect-no-data');
                }, ms);
            };
            const onDrain = (): void => {
                if (this.options.sink.isBackpressured()) return;
                this.options.sink.removeDrainListener(onDrain);
                backpressured = false;
                if (pressureTimer !== null) clearTimeout(pressureTimer);
                pressureTimer = null;
                if (!firstDataPending && !settled && !this.stopped && this.options.isCurrent()) {
                    if (closeForQuality()) return;
                    armSilence();
                    source.resume();
                }
            };
            // 初回データの後処理。切替の門つきでは門が開いた時点 (PAT/PMT がそろった後) に行う
            const startFirstData = (afterStart?: () => void): void => {
                firstData = true;
                this.lastBackendId = backend?.backendId ?? this.lastBackendId;
                if (dataTimeout !== null) clearTimeout(dataTimeout);
                this.options.onGapEnd();
                if (this.gapCount > 0) this.options.onReconnectState(false);
                this.startStableTimer();
                source.pause();
                firstDataPending = true;
                void Promise.resolve()
                    .then(() => this.options.onFirstData(source, firstDataInfo()))
                    .then(() => afterStart?.())
                    .catch(error => {
                        const err = error instanceof Error ? error : new Error(String(error));
                        this.options.onStartError(err);
                        this.options.creator.markClose(source, 'teardown');
                        deferredEnd = { error: err };
                    })
                    .finally(() => {
                        firstDataPending = false;
                        if (deferredEnd !== null) finish(deferredEnd);
                        else if (
                            !settled &&
                            !backpressured &&
                            !this.stopped &&
                            this.options.isCurrent() &&
                            !closeForQuality()
                        ) {
                            armSilence();
                            source.resume();
                        }
                    });
            };
            const writePackets = (packets: Buffer | null): void => {
                if (packets !== null && !this.options.sink.write(packets)) {
                    source.pause();
                    if (!backpressured) this.options.sink.addDrainListener(onDrain);
                    backpressured = true;
                    if (silenceTimer !== null) clearTimeout(silenceTimer);
                    silenceTimer = null;
                    const ms = this.options.reconnectConfig?.backpressureTimeoutMs ?? 0;
                    if (ms > 0 && pressureTimer === null) {
                        pressureTimer = setTimeout(() => {
                            if (!settled && !this.stopped && this.options.isCurrent()) {
                                failWrite(
                                    Object.assign(new Error('Recording write backpressure timeout'), {
                                        code: 'STORAGE_WRITE_STALLED',
                                    }),
                                );
                            }
                        }, ms);
                    }
                }
            };
            const failWrite = (error: unknown): void => {
                const err = error instanceof Error ? error : new Error(String(error));
                if (settled || writeInterrupted) return;
                writeInterrupted = true;
                if (this.options.recoverWriteError !== undefined) this.claimedWriteErrors.set(err, this.options.sink);
                this.options.creator.markClose(source, 'write-error');
                if (this.options.recoverWriteError === undefined) this.options.onWriteError(err);
                else {
                    source.pause();
                    // closeイベントが先に来てもwrite-errorを保持する。
                    deferredEnd = { error: err };
                }
                finish({ error: err });
                if (this.options.recoverWriteError !== undefined)
                    this.options.creator.closeStream(source, 'write-error');
            };
            const closeForQuality = (): boolean => {
                if (
                    !qualityPending ||
                    settled ||
                    writeInterrupted ||
                    backpressured ||
                    firstDataPending ||
                    this.stopped ||
                    !this.options.isCurrent() ||
                    this.options.boundaryDecided() ||
                    Date.now() >= this.options.deadline() ||
                    Date.now() - this.lastQualityReconnectAt < 30000
                )
                    return false;
                qualityPending = false;
                this.lastQualityReconnectAt = Date.now();
                this.options.creator.markClose?.(source, 'quality-degraded');
                const error = Object.assign(new Error('Sustained TS header errors'), {
                    code: 'STREAM_QUALITY_DEGRADED',
                });
                finish({ error });
                this.options.creator.closeStream(source, 'quality-degraded');
                return true;
            };
            const checkQuality = (packets: Buffer): void => {
                if (quality !== null && quality.observe(packets) && Date.now() - this.lastQualityReconnectAt >= 30000)
                    qualityPending = true;
                closeForQuality();
            };
            const onData = (chunk: Buffer): void => {
                if (settled || writeInterrupted) return;
                if (gate !== null) {
                    try {
                        const packets = gate.push(framer.push(chunk));
                        if (packets === null) return;
                        gate = null;
                        startFirstData();
                        this.options.onChunk(packets);
                        writePackets(packets);
                        checkQuality(packets);
                    } catch (error) {
                        failWrite(error);
                    }
                    return;
                }
                if (!firstData) startFirstData();
                this.options.onChunk(chunk);
                try {
                    const packets = this.options.preserveRawBytes === true ? chunk : framer.push(chunk);
                    if (packets !== null) {
                        armSilence();
                        writePackets(packets);
                        checkQuality(packets);
                    }
                } catch (error) {
                    failWrite(error);
                }
            };
            const onEnd = (): void => finish();
            const onClose = (): void => {
                const error = source.errored;
                finish(error instanceof Error ? { error } : {});
            };
            const onError = (error: Error): void => finish({ error });

            this.interruptWrite = failWrite;
            source.on('data', onData);
            source.once('end', onEnd);
            source.once('close', onClose);
            source.once('error', onError);
            const alreadyEnded = source.readableEnded === true || source.destroyed === true;
            if (this.gapCount > 0) {
                const firstDataWaitMs = Math.min(
                    this.options.reconnectConfig?.firstDataTimeoutMs ?? FIRST_DATA_TIMEOUT_MS,
                    Math.max(0, this.options.deadline() - Date.now()),
                );
                dataTimeout = setTimeout(() => {
                    this.options.creator.closeStream(source, 'reconnect-no-data');
                    finish();
                }, firstDataWaitMs);
            }
            if (initialChunks.length > 0 && gate !== null) {
                source.pause();
                onData(Buffer.concat(initialChunks));
                if (alreadyEnded) finish();
                else if (gate !== null) source.resume();
            } else if (initialChunks.length > 0) {
                startFirstData(() => {
                    for (const chunk of initialChunks) onData(chunk);
                    if (alreadyEnded) {
                        const error = source.errored;
                        finish(error instanceof Error ? { error } : {});
                    }
                });
            } else {
                if (alreadyEnded) {
                    const error = source.errored;
                    finish(error instanceof Error ? { error } : {});
                } else {
                    source.resume();
                }
            }
        });
    }

    private delay(ms: number): Promise<void> {
        return new Promise(resolve => {
            const until = Date.now() + ms;
            const poll = (): void => {
                if (this.stopped || Date.now() >= until) return resolve();
                setTimeout(poll, Math.min(50, Math.max(1, until - Date.now())));
            };
            poll();
        });
    }

    private shouldLogReconnect(): boolean {
        return this.reconnectAttempt <= 5 || this.reconnectAttempt % 12 === 0;
    }

    private startStableTimer(): void {
        if (this.stableTimer !== null) clearTimeout(this.stableTimer);
        this.stableTimer = setTimeout(() => {
            this.reconnectAttempt = 0;
            this.stableTimer = null;
        }, this.options.reconnectConfig?.stableMs ?? STABLE_MS);
    }
}

/**
 * 空でない理由を `; ` で連結する
 * @param reasons: Array<string | null>
 * @return string | null 理由が無ければ null
 */
function joinFailoverReasons(reasons: Array<string | null>): string | null {
    const parts = reasons.filter((reason): reason is string => reason !== null && reason !== '');
    return parts.length === 0 ? null : parts.join('; ');
}
