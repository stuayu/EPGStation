/**
 * プレイヤーの再読み込み (再試行・リロードボタン) の連打ガードと世代管理。
 * 進行中の読み直しがある間の再要求は捨て、古い世代の完了通知は現在の状態へ反映しない。
 * 新しい状態機械は作らず、既存の quality switch ID・playback session ID は別途そのまま使う。
 */
export class PlayerReloadGate {
    private inFlight = false;
    private generation = 0;

    /**
     * 読み直しを開始する。進行中なら null (二重起動しない)。
     * @return 開始した世代 (完了時に finish へ渡す) または null
     */
    public begin(): number | null {
        if (this.inFlight === true) return null;
        this.inFlight = true;
        return this.generation;
    }

    /**
     * 読み直しの完了を通知する。世代が古い (reset 後) なら何もしない。
     * finally から必ず呼ぶことで、失敗してもボタンが永久に無効にならない。
     * @param generation begin が返した世代
     * @return 現在の世代の完了なら true
     */
    public finish(generation: number): boolean {
        if (generation !== this.generation) return false;
        this.inFlight = false;
        return true;
    }

    /**
     * 配信対象が変わったときに呼ぶ。進行中の読み直しの完了は以後無効になる。
     */
    public reset(): void {
        this.generation++;
        this.inFlight = false;
    }

    /** 読み直しが進行中か */
    public isBusy(): boolean {
        return this.inFlight === true;
    }
}
