/** ライブが終了・エラーになったときの再接続の回数と間隔を決める。タイマーは持たない */
export default class NativeLiveReconnect {
    public static readonly DELAYS_MS: readonly number[] = [1000, 3000, 10000];

    /** この時間だけ連続して再生できたら、回数を最初から数える (ms) */
    public static readonly STABLE_MS = 30000;

    private count = 0;
    private stableSince: number | null = null;

    public get attempts(): number {
        return this.count;
    }

    /** 次の再接続までの待ち時間。回数を使い切ったら null */
    public next(): number | null {
        this.stableSince = null;
        if (this.count >= NativeLiveReconnect.DELAYS_MS.length) return null;

        return NativeLiveReconnect.DELAYS_MS[this.count++];
    }

    /** clock の観測。短時間だけ再生して切れる配信で、回数が戻り続けないようにする */
    public observe(now: number, playing: boolean): void {
        if (!playing) {
            this.stableSince = null;

            return;
        }
        this.stableSince ??= now;
        if (now - this.stableSince >= NativeLiveReconnect.STABLE_MS) this.count = 0;
    }

    public reset(): void {
        this.count = 0;
        this.stableSince = null;
    }
}
