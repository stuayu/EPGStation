/**
 * 送信元 IP ごとの応答数を 1 秒あたり上限で抑える。
 * 上限を超えた M-SEARCH には応答しない (反射増幅・応答の洪水を防ぐ)
 */
export default class DlnaSsdpRateLimiter {
    private static readonly WINDOW_MS = 1000;
    private static readonly MAX_PER_WINDOW = 10;
    // 記録する送信元の上限。超えたら古い記録から捨てる (メモリを増やさない)
    private static readonly MAX_TRACKED_SENDERS = 1024;

    private readonly windows = new Map<string, { startedAt: number; count: number }>();

    /**
     * 応答 1 件分の枠を取る。枠が無ければ false
     * @param senderIp: string
     * @param nowMs: number
     * @return boolean
     */
    public tryAcquire(senderIp: string, nowMs: number): boolean {
        const current = this.windows.get(senderIp);
        if (current === undefined || nowMs - current.startedAt >= DlnaSsdpRateLimiter.WINDOW_MS) {
            this.prune(nowMs);
            this.windows.set(senderIp, { startedAt: nowMs, count: 1 });
            return true;
        }
        if (current.count >= DlnaSsdpRateLimiter.MAX_PER_WINDOW) return false;
        current.count++;
        return true;
    }

    /**
     * 期限切れの記録を捨てる。それでも多すぎるときは先頭 (古い順) から捨てる
     * @param nowMs: number
     */
    private prune(nowMs: number): void {
        if (this.windows.size < DlnaSsdpRateLimiter.MAX_TRACKED_SENDERS) return;
        for (const [ip, entry] of this.windows) {
            if (nowMs - entry.startedAt >= DlnaSsdpRateLimiter.WINDOW_MS) this.windows.delete(ip);
        }
        for (const ip of this.windows.keys()) {
            if (this.windows.size < DlnaSsdpRateLimiter.MAX_TRACKED_SENDERS) break;
            this.windows.delete(ip);
        }
    }
}
