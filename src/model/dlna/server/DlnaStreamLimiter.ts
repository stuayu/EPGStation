/**
 * 同時に配信する録画の本数を制限する。上限を超えたら取得できない (呼び出し側は 503 を返す)
 */
export default class DlnaStreamLimiter {
    private readonly max: number;
    private active = 0;

    /**
     * @param max: number 同時配信の上限 (既定 8)
     */
    constructor(max = 8) {
        this.max = max;
    }

    /**
     * 1 本分の枠を取る。返り値の関数を呼ぶと枠を返す (何度呼んでも 1 回分)。上限なら null
     * @return (() => void) | null
     */
    public tryAcquire(): (() => void) | null {
        if (this.active >= this.max) return null;
        this.active++;
        let released = false;
        return () => {
            if (released) return;
            released = true;
            this.active--;
        };
    }

    /**
     * 現在の使用本数 (テストと診断用)
     * @return number
     */
    public getActiveCount(): number {
        return this.active;
    }
}
