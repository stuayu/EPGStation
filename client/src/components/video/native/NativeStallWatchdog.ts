/** 停止の判定に使う 1 回分の観測値 */
export interface NativeStallSample {
    /** 単調時計の現在時刻 (ms) */
    now: number;
    /** clock が報告した再生位置 (秒)。まだ受け取っていなければ null */
    position: number | null;
    /** clock が buffering を報告しているか */
    buffering: boolean;
    /** 再生を始めていて監視すべきか (一時停止・背景音声・画面非表示・シーク中は false) */
    watching: boolean;
}

/** 観測の結果。recover は読み直し、give-up は回数を使い切ってエラーにすること */
export type NativeStallAction = { kind: 'none' } | { kind: 'recover'; attempt: number } | { kind: 'give-up' };

/** 確認の間隔がこれより空いたら、JS が止まっていた (アプリが背景・PiP にいた等) とみなす (ms)。通常の確認間隔は 1 秒 */
export const NATIVE_STALL_SUSPEND_GAP_MS = 3000;

/**
 * 前回の確認から時間が空きすぎたか。アプリが背景・PiP に回って JS のタイマーが止まっていた間は、
 * ネイティブの再生が進んでいても JS が位置の更新を受け取れない。復帰した最初の確認で「何十秒も止まっていた」と数えて
 * 配信を作り直すと、映像が出ない・音声が切れる状態になるため、空いた間は停止として数えない。
 * @param previousAt 前回の確認時刻 (単調時計、ms)。まだ無ければ null
 * @param now 今回の確認時刻 (ms)
 * @param maxGapMs 空いてよい最大の間隔
 * @return 空きすぎなら true
 */
export function isSuspendedGap(previousAt: number | null, now: number, maxGapMs: number = NATIVE_STALL_SUSPEND_GAP_MS): boolean {
    return previousAt !== null && now - previousAt > maxGapMs;
}

/** 位置の変化とみなす最小量 (秒)。clock の丸め誤差で進行扱いにしないため */
const POSITION_EPSILON_SEC = 0.05;

/**
 * 再生が止まったまま (位置が進まない、または buffering が続く) を検出し、読み直すかを決める。
 * 読み直しは 1 回目 10 秒・2 回目 20 秒・3 回目 40 秒の停止で行い、その後の停止でエラーにする。
 * 読み直しのたびに停止の計測を仕切り直し、位置が進み始めたら回数を 0 へ戻す。
 * タイマーは持たず、呼び出し側が一定間隔で observe() を呼ぶ。
 */
export default class NativeStallWatchdog {
    private static readonly DEFAULT_THRESHOLDS_MS: readonly number[] = [10000, 20000, 40000];

    private readonly thresholdsMs: readonly number[];
    private recoverCount = 0;
    private exhausted = false;
    private lastPosition: number | null = null;
    private lastProgressAt = 0;
    private bufferingSince: number | null = null;

    /**
     * @param thresholdsMs 読み直しごとの停止時間 (ms)。配列の長さが読み直しの最大回数になる
     */
    constructor(thresholdsMs: readonly number[] = NativeStallWatchdog.DEFAULT_THRESHOLDS_MS) {
        this.thresholdsMs = thresholdsMs;
    }

    /** 読み込みを始めた時刻から停止の計測を始める。読み直し回数は保つ */
    public arm(now: number): void {
        this.lastPosition = null;
        this.lastProgressAt = now;
        this.bufferingSince = null;
    }

    /** 利用者の操作・配信先の変更で呼ぶ。回数と「回数を使い切った」状態も戻す */
    public reset(now: number): void {
        this.recoverCount = 0;
        this.exhausted = false;
        this.arm(now);
    }

    /** 読み直しを使った回数 (テストと表示用) */
    public get attempts(): number {
        return this.recoverCount;
    }

    /**
     * 観測値から次の動作を決める。
     * @param sample 現在の観測値
     * @return 何もしない / 読み直す (回数を含む) / 回数を使い切ってエラーにする
     */
    public observe(sample: NativeStallSample): NativeStallAction {
        if (this.exhausted === true) return { kind: 'none' };
        if (sample.watching === false) {
            this.arm(sample.now);

            return { kind: 'none' };
        }

        this.updateProgress(sample);
        this.updateBuffering(sample);

        const sinceProgress = sample.now - this.lastProgressAt;
        const sinceBuffering = this.bufferingSince === null ? 0 : sample.now - this.bufferingSince;
        const stalledMs = Math.max(sinceProgress, sinceBuffering);
        const index = Math.min(this.recoverCount, this.thresholdsMs.length - 1);
        if (stalledMs < this.thresholdsMs[index]) return { kind: 'none' };

        if (this.recoverCount < this.thresholdsMs.length) {
            this.recoverCount += 1;
            this.arm(sample.now);

            return { kind: 'recover', attempt: this.recoverCount };
        }

        this.exhausted = true;

        return { kind: 'give-up' };
    }

    /** 位置が動いたら進行時刻を更新し、回数を 0 へ戻す。最初の位置は基準にするだけ */
    private updateProgress(sample: NativeStallSample): void {
        if (sample.position === null) return;
        if (this.lastPosition === null) {
            this.lastPosition = sample.position;

            return;
        }
        if (Math.abs(sample.position - this.lastPosition) <= POSITION_EPSILON_SEC) return;

        this.lastPosition = sample.position;
        this.lastProgressAt = sample.now;
        this.recoverCount = 0;
    }

    /** buffering が続き始めた時刻を覚える。解除されたら計測を止める */
    private updateBuffering(sample: NativeStallSample): void {
        if (sample.buffering === false) {
            this.bufferingSince = null;

            return;
        }
        if (this.bufferingSince === null) this.bufferingSince = sample.now;
    }
}
