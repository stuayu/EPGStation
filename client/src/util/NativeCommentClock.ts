/** ネイティブの clock 通知の間を補間する。 */
export function playbackClock(position: number, sampledAt: number, running: boolean, now: number, rate: number = 1): number {
    return position + (running ? (Math.max(0, now - sampledAt) / 1000) * rate : 0);
}

/** 再生中に期限に達したコメントだけを取り出す。 */
export function takeDueComments<T>(queue: Array<{ comment: T; due: number }>, now: number, running: boolean): { ready: T[]; pending: Array<{ comment: T; due: number }> } {
    if (!running) return { ready: [], pending: queue };
    return { ready: queue.filter(item => item.due <= now).map(item => item.comment), pending: queue.filter(item => item.due > now) };
}
