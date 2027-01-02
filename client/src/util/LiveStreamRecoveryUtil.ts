/** ライブ配信の再接続が必要になる契機。 */
export type LiveStreamRecoveryTrigger =
    | 'stream-stopped'
    | 'source-stalled'
    | 'mpegts-complete'
    | 'stream-ended'
    | 'mpegts-fatal-network'
    | 'hls-fatal'
    | 'frame-stalled'
    | 'buffer-underrun'
    | 'background-resume';

export interface LiveStreamRecoveryObservation {
    isLive: boolean;
    paused: boolean;
    leaving: boolean;
    changing: boolean;
    online: boolean;
    trigger: LiveStreamRecoveryTrigger;
    diagnosticReason?: string;
    diagnosticGeneration?: number;
    currentGeneration?: number;
    underrunDurationMs?: number;
}

/** 視聴中断の状態と契機から、自動再接続の可否を決める。 */
export const shouldRecoverLiveStream = (observation: LiveStreamRecoveryObservation): boolean => {
    if (!observation.isLive || observation.paused || observation.leaving || observation.changing || !observation.online) return false;
    if (observation.trigger === 'stream-stopped') {
        return observation.currentGeneration !== undefined && observation.diagnosticGeneration === observation.currentGeneration &&
            (observation.diagnosticReason === 'upstream-end' || observation.diagnosticReason === 'encoder-exit');
    }
    if (observation.trigger === 'source-stalled') return observation.currentGeneration !== undefined && observation.diagnosticGeneration === observation.currentGeneration;
    if (observation.trigger === 'buffer-underrun') return (observation.underrunDurationMs ?? 0) >= 5000;
    return true;
};

/** attempt は 1 始まり。乱数を引数で受け取り、待機時間を最大 15 秒に抑える。 */
export const getLiveStreamRetryDelay = (attempt: number, random: number): number => {
    const exponent = Math.max(0, Math.min(5, Math.floor(attempt) - 1));
    const base = Math.min(15_000, 500 * 2 ** exponent);
    const jitter = Math.max(0, Math.min(1, random));
    if (base === 15_000) return Math.round(12_500 + 2_500 * jitter);
    return Math.min(15_000, Math.round(base * (1 + 0.2 * jitter)));
};

/** 短い枯渇を過去の正常な観測時間で水増しせず、連続した無進行だけを数える。 */
export const updateLiveUnderrunSince = (
    since: number | null,
    observation: { at: number; currentTime: number; previousCurrentTime?: number; bufferedAhead: number | null; paused: boolean; readyState: number },
): number | null => {
    if (observation.paused || observation.readyState >= 3 || (observation.bufferedAhead ?? 0) > 1 ||
        (observation.previousCurrentTime !== undefined && Math.abs(observation.currentTime - observation.previousCurrentTime) > 0.05)) return null;
    return since ?? observation.at;
};
