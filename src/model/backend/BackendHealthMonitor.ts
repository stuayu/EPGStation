import { inject, injectable } from 'inversify';
import ILogger from '../ILogger';
import ILoggerModel from '../ILoggerModel';
import BackendCircuitBreaker, { BackendBreakerState } from './BackendCircuitBreaker';
import BackendUrlRedactor from './BackendUrlRedactor';
import IBackendRegistry from './IBackendRegistry';
import IBackendHealthMonitor, { BackendHealth, BackendRuntimeSnapshot } from './IBackendHealthMonitor';
import IBackendProvider from './IBackendProvider';

/** バックエンドごとの実行時の状態 */
interface BackendRuntime {
    breaker: BackendCircuitBreaker;
    statusBreaker: BackendCircuitBreaker;
    lastStatus: { ok: boolean; checkedAt: number; error: string | null } | null;
    lastStream: { ok: boolean; at: number; error: string | null } | null;
    activeUpstreams: number;
    lastError: string | null;
}

/**
 * バックエンドの死活監視と遮断器の状態を保持する (Service プロセス内メモリ)。
 *
 * getStatus() を 30 秒ごとに呼ぶ (タイムアウト 5 秒)。HTTP の応答だけでは配信が成り立つか分からないため、
 * ストリーム取得の成功・失敗 (Router 経由で報告される) と組み合わせて健全性を決める。
 * 状態は段階 3 で Operator と共有するまで各プロセスごとに持つ。
 */
@injectable()
export default class BackendHealthMonitor implements IBackendHealthMonitor {
    private static readonly PROBE_INTERVAL_MS = 30 * 1000;
    private static readonly PROBE_TIMEOUT_MS = 5 * 1000;

    private registry: IBackendRegistry;
    private log: ILogger;
    private runtimes = new Map<string, BackendRuntime>();
    private timer: ReturnType<typeof setInterval> | null = null;
    private probing = false;

    constructor(
        @inject('IBackendRegistry') registry: IBackendRegistry,
        @inject('ILoggerModel') loggerModel: ILoggerModel,
    ) {
        this.registry = registry;
        this.log = loggerModel.getLogger();
    }

    /**
     * 定期監視を開始する。開始直後に 1 回取り、以後 30 秒ごと
     */
    public ensureStarted(): void {
        if (this.timer !== null) return;
        this.timer = setInterval(() => {
            void this.probeAll();
        }, BackendHealthMonitor.PROBE_INTERVAL_MS);
        this.timer.unref?.();
        void this.probeAll();
    }

    /**
     * 定期監視を止める
     */
    public stop(): void {
        if (this.timer !== null) clearInterval(this.timer);
        this.timer = null;
    }

    /**
     * 有効な全バックエンドの状態を 1 回ずつ取る。前回がまだ終わっていなければ何もしない
     * @return Promise<void>
     */
    public async probeAll(): Promise<void> {
        if (this.probing === true) return;
        this.probing = true;
        try {
            const providers = this.registry
                .getEntries()
                .filter(entry => entry.policy.enabled === true)
                .map(entry => entry.provider);
            await Promise.all(providers.map(provider => this.probeOne(provider)));
        } finally {
            this.probing = false;
        }
    }

    /**
     * 状態のスナップショットを返す
     * @param backendId: string
     * @return BackendRuntimeSnapshot
     */
    public getSnapshot(backendId: string): BackendRuntimeSnapshot {
        const runtime = this.getRuntime(backendId);
        const now = Date.now();
        const streamState = runtime.breaker.getState(now);
        const statusState = runtime.statusBreaker.getState(now);
        const state =
            streamState === 'open' || statusState === 'open'
                ? 'open'
                : streamState === 'half-open' || statusState === 'half-open'
                  ? 'half-open'
                  : 'closed';
        const statusFailed = runtime.lastStatus?.ok === false;
        const streamFailed = runtime.lastStream?.ok === false;

        let health: BackendHealth = 'healthy';
        if (state === 'open' || (statusFailed && streamFailed)) {
            health = 'down';
        } else if (
            statusFailed ||
            streamFailed ||
            state === 'half-open' ||
            runtime.breaker.getConsecutiveFailures() > 0 ||
            runtime.statusBreaker.getConsecutiveFailures() > 0
        ) {
            health = 'degraded';
        }

        return {
            backendId,
            health,
            breaker: {
                state,
                consecutiveFailures: Math.max(
                    runtime.breaker.getConsecutiveFailures(),
                    runtime.statusBreaker.getConsecutiveFailures(),
                ),
                openedAt: runtime.breaker.getOpenedAt() ?? runtime.statusBreaker.getOpenedAt(),
            },
            lastStatus: runtime.lastStatus === null ? null : { ...runtime.lastStatus },
            lastStream: runtime.lastStream === null ? null : { ...runtime.lastStream },
            activeUpstreams: runtime.activeUpstreams,
            lastError: runtime.lastError,
        };
    }

    /**
     * 候補に入れてよいか
     * @param backendId: string
     * @return boolean
     */
    public canAttempt(backendId: string): boolean {
        const runtime = this.getRuntime(backendId);
        const now = Date.now();
        return runtime.breaker.canAttempt(now) && runtime.statusBreaker.canAttempt(now);
    }

    /**
     * 試験の開始を記録する
     * @param backendId: string
     */
    public beginStreamAttempt(backendId: string): boolean {
        const runtime = this.getRuntime(backendId);
        const now = Date.now();
        if (!runtime.breaker.canAttempt(now) || !runtime.statusBreaker.canAttempt(now)) return false;
        runtime.statusBreaker.beginAttempt(now);
        return runtime.breaker.beginAttempt(now);
    }

    /**
     * 成功を記録する
     * @param backendId: string
     */
    public reportStreamSuccess(backendId: string): void {
        const runtime = this.getRuntime(backendId);
        runtime.breaker.recordSuccess();
        runtime.lastStream = { ok: true, at: Date.now(), error: null };
    }

    /**
     * 失敗を記録する
     * @param backendId: string
     * @param message: string
     */
    public reportStreamFailure(backendId: string, message: string): void {
        const runtime = this.getRuntime(backendId);
        const now = Date.now();
        const redacted = BackendUrlRedactor.redactText(message);
        const before = runtime.breaker.getState(now);
        runtime.breaker.recordFailure(now);
        runtime.lastStream = { ok: false, at: now, error: redacted };
        runtime.lastError = redacted;
        this.logIfOpened(backendId, before, runtime.breaker.getState(now));
    }

    /**
     * 上流の増減を数える
     * @param backendId: string
     */
    public retainUpstream(backendId: string): void {
        this.getRuntime(backendId).activeUpstreams++;
    }

    /**
     * 上流の減少を数える (0 未満にはしない)
     * @param backendId: string
     */
    public releaseUpstream(backendId: string): void {
        const runtime = this.getRuntime(backendId);
        runtime.activeUpstreams = Math.max(0, runtime.activeUpstreams - 1);
    }

    /**
     * 張っている上流の数
     * @param backendId: string
     * @return number
     */
    public getActiveUpstreams(backendId: string): number {
        return this.getRuntime(backendId).activeUpstreams;
    }

    /**
     * 1 バックエンドの getStatus() を取り、結果を記録する
     * @param provider: IBackendProvider
     */
    private async probeOne(provider: IBackendProvider): Promise<void> {
        const runtime = this.getRuntime(provider.id);
        try {
            await withTimeout(
                provider.getStatus(),
                BackendHealthMonitor.PROBE_TIMEOUT_MS,
                `StatusTimeout: ${BackendHealthMonitor.PROBE_TIMEOUT_MS}ms`,
            );
            runtime.statusBreaker.recordSuccess();
            runtime.lastStatus = { ok: true, checkedAt: Date.now(), error: null };
        } catch (err: unknown) {
            const now = Date.now();
            const message = BackendUrlRedactor.redactText(BackendHealthMonitor.toErrorText(err));
            const before = runtime.statusBreaker.getState(now);
            runtime.statusBreaker.recordFailure(now);
            runtime.lastStatus = { ok: false, checkedAt: now, error: message };
            runtime.lastError = message;
            this.log.system.debug(`backend status check failed: ${provider.id}: ${message}`);
            this.logIfOpened(provider.id, before, runtime.statusBreaker.getState(now));
        }
    }

    /**
     * open に変わった瞬間だけ警告を出す (監視の度に出すと埋もれるため)
     * @param backendId: string
     * @param before: BackendBreakerState
     * @param after: BackendBreakerState
     */
    private logIfOpened(backendId: string, before: BackendBreakerState, after: BackendBreakerState): void {
        if (before !== 'open' && after === 'open') {
            this.log.system.warn(`backend circuit opened: ${backendId}`);
        }
    }

    /**
     * 実行時の状態を返す (未登録の id は初期状態を作る)
     * @param backendId: string
     * @return BackendRuntime
     */
    private getRuntime(backendId: string): BackendRuntime {
        let runtime = this.runtimes.get(backendId);
        if (runtime === undefined) {
            runtime = {
                breaker: new BackendCircuitBreaker(),
                statusBreaker: new BackendCircuitBreaker(),
                lastStatus: null,
                lastStream: null,
                activeUpstreams: 0,
                lastError: null,
            };
            this.runtimes.set(backendId, runtime);
        }

        return runtime;
    }

    /**
     * 例外を読める文字列にする。mirakurun クライアントは Error ではなく応答オブジェクトを throw することがある
     * @param err: unknown
     * @return string
     */
    private static toErrorText(err: unknown): string {
        if (err instanceof Error) {
            return err.message;
        }
        if (typeof err === 'object' && err !== null) {
            const e = err as { status?: unknown; statusText?: unknown; message?: unknown };
            if (typeof e.message === 'string') return e.message;
            if (typeof e.status === 'number') {
                return `HTTP ${e.status}${typeof e.statusText === 'string' ? ` ${e.statusText}` : ''}`;
            }

            return 'unknown error';
        }

        return String(err);
    }
}

/**
 * Promise に時間制限をつける。時間切れは reject にし、元の Promise の結果は捨てる
 * @param promise: Promise<T>
 * @param ms: number
 * @param message: string 時間切れのエラー内容
 * @return Promise<T>
 */
function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(message)), ms);
        promise.then(
            value => {
                clearTimeout(timer);
                resolve(value);
            },
            err => {
                clearTimeout(timer);
                reject(err);
            },
        );
    });
}
