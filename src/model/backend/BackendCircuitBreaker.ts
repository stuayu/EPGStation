/** バックエンドの遮断器の状態。open は選ばず、half-open は試験的に 1 回だけ使う */
export type BackendBreakerState = 'closed' | 'open' | 'half-open';

/**
 * 1 バックエンドの Circuit Breaker (純粋な状態機械。時刻は引数で渡す)。
 *
 * - closed: 通常。連続失敗が FAILURE_THRESHOLD 回に達すると open へ移る
 * - open: 選ばない。OPEN_DURATION_MS 経過すると half-open として扱う
 * - half-open: 試験の 1 回だけ選べる。成功で closed、失敗で open (再び OPEN_DURATION_MS 待つ)
 *
 * 試験中の要求が結果を返さないまま止まっても永久に塞がらないよう、TRIAL_TIMEOUT_MS 経過で試験中扱いを解く。
 */
export default class BackendCircuitBreaker {
    private static readonly FAILURE_THRESHOLD = 3;
    private static readonly OPEN_DURATION_MS = 60 * 1000;
    private static readonly TRIAL_TIMEOUT_MS = 60 * 1000;

    private consecutiveFailures = 0;
    private openedAt: number | null = null;
    private trialStartedAt: number | null = null;
    private trialOwner: symbol | undefined;

    /**
     * 現在の状態を返す
     * @param now: number epoch ms
     * @return BackendBreakerState
     */
    public getState(now: number): BackendBreakerState {
        if (this.openedAt === null) return 'closed';
        if (now - this.openedAt >= BackendCircuitBreaker.OPEN_DURATION_MS) return 'half-open';

        return 'open';
    }

    /**
     * 今この時点で候補に入れてよいか。half-open は試験中でなければ入れる
     * @param now: number epoch ms
     * @return boolean
     */
    public canAttempt(now: number): boolean {
        const state = this.getState(now);
        if (state === 'closed') return true;
        if (state === 'open') return false;

        return !this.isTrialInFlight(now);
    }

    /**
     * 要求を開始したことを記録する。half-open のときだけ試験中になる
     * @param now: number epoch ms
     */
    public beginAttempt(now: number, owner?: symbol): boolean {
        if (!this.canAttempt(now)) return false;
        if (this.getState(now) === 'half-open') {
            this.trialStartedAt = now;
            this.trialOwner = owner;
        }
        return true;
    }

    /** 自分の試験権だけを解放する。成否や cooldown は変更しない。 */
    public cancelAttempt(owner: symbol): boolean {
        if (this.trialOwner !== owner) return false;
        this.trialOwner = undefined;
        this.trialStartedAt = null;
        return true;
    }

    /**
     * 成功を記録する。遮断器を閉じて連続失敗を 0 に戻す
     */
    public recordSuccess(): void {
        this.consecutiveFailures = 0;
        this.openedAt = null;
        this.trialStartedAt = null;
        this.trialOwner = undefined;
    }

    /**
     * 失敗を記録する。closed では閾値到達で open、half-open では再び open にする
     * @param now: number epoch ms
     */
    public recordFailure(now: number): void {
        const state = this.getState(now);
        this.consecutiveFailures++;
        this.trialStartedAt = null;
        this.trialOwner = undefined;
        if (state === 'half-open') {
            this.openedAt = now;
        } else if (state === 'closed' && this.consecutiveFailures >= BackendCircuitBreaker.FAILURE_THRESHOLD) {
            this.openedAt = now;
        }
    }

    /**
     * 連続失敗の回数
     * @return number
     */
    public getConsecutiveFailures(): number {
        return this.consecutiveFailures;
    }

    /**
     * open になった時刻 (閉じているときは null)
     * @return number | null
     */
    public getOpenedAt(): number | null {
        return this.openedAt;
    }

    /**
     * 試験中か (期限切れの試験は試験中とみなさない)
     * @param now: number epoch ms
     * @return boolean
     */
    private isTrialInFlight(now: number): boolean {
        return this.trialStartedAt !== null && now - this.trialStartedAt < BackendCircuitBreaker.TRIAL_TIMEOUT_MS;
    }
}
