/** 実況接続の状態と、そのイベントに対する遷移。 */
export type JikkyoConnectionState = 'idle' | 'connecting-watch' | 'fetching-room' | 'connecting-comment' | 'syncing' | 'live' | 'reconnecting' | 'failed' | 'closed';
export type JikkyoConnectionEvent = 'start' | 'watch-open' | 'room' | 'comment-open' | 'synced' | 'failure' | 'retry' | 'close';

export function transitionJikkyoState(state: JikkyoConnectionState, event: JikkyoConnectionEvent): JikkyoConnectionState {
    if (state === 'closed') return state;
    if (event === 'close') return 'closed';
    if (event === 'failure' && state !== 'idle') return 'reconnecting';
    if (state === 'idle' && event === 'start') return 'connecting-watch';
    if ((state === 'reconnecting' || state === 'failed') && event === 'retry') return 'connecting-watch';
    if (state === 'connecting-watch' && event === 'watch-open') return 'fetching-room';
    if (state === 'fetching-room' && event === 'room') return 'connecting-comment';
    if (state === 'connecting-comment' && event === 'comment-open') return 'syncing';
    if (state === 'syncing' && event === 'synced') return 'live';
    return state;
}

/** 5 秒から指数的に増やし、最大 60 秒で再試行する。 */
export function jikkyoRetryDelay(attempt: number, random: number): number {
    const base = Math.min(60_000, 5_000 * 2 ** Math.min(Math.max(attempt - 1, 0), 10));
    return Math.min(60_000, Math.round(base * (0.5 + Math.max(0, Math.min(1, random)))));
}
