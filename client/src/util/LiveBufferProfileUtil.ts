/** ライブ再生の端末別バッファ設定。 */
export type LiveBufferProfile = 'low-latency' | 'balanced' | 'stable' | 'auto';
export type AutoLiveBufferLevel = 0 | 1 | 2;

export interface AutoLiveBufferState {
    level: AutoLiveBufferLevel;
    lastAdjustmentAt: number;
}

const RECOVERY_INTERVAL_MS = 10 * 60 * 1000;

/** 自動調整は balanced から開始する。 */
export function createAutoLiveBufferState(now: number): AutoLiveBufferState {
    return { level: 0, lastAdjustmentAt: now };
}

/** 停滞で一段上げ、無停滞 10 分ごとに一段戻す。 */
export function transitionAutoLiveBufferState(
    state: AutoLiveBufferState,
    event: 'waiting' | 'tick' | 'inactive',
    now: number,
): AutoLiveBufferState {
    if (event === 'inactive') return { ...state, lastAdjustmentAt: now };
    if (event === 'waiting') {
        return { level: Math.min(2, state.level + 1) as AutoLiveBufferLevel, lastAdjustmentAt: now };
    }
    if (state.level > 0 && now - state.lastAdjustmentAt >= RECOVERY_INTERVAL_MS) {
        return { level: (state.level - 1) as AutoLiveBufferLevel, lastAdjustmentAt: now };
    }
    return state;
}

/** mpegts.js の初期設定を生成する。 */
export function getMpegtsLiveBufferConfig(profile: LiveBufferProfile, autoLevel: AutoLiveBufferLevel = 0) {
    const level = profile === 'auto' ? autoLevel : profile === 'stable' ? 2 : profile === 'low-latency' ? -1 : 0;
    return {
        enableWorker: true,
        // stash は無効にするとネットワークの chunk 境界で TS/PES を取りこぼしやすい。
        // stash を無効化せず初期 300KiB 待ちにも戻さない挙動を明示固定する (全プロファイル共通)。
        enableStashBuffer: true,
        stashInitialSize: 64 * 1024,
        liveBufferLatencyChasing: true,
        liveBufferLatencyMinRemain: level === 2 ? 8 : level === 1 ? 4 : 0.5,
        liveBufferLatencyMaxLatency: level === 2 ? 15 : level === 1 ? 8 : level === -1 ? 1.5 : 2,
        autoCleanupSourceBuffer: true,
        autoCleanupMaxBackwardDuration: 30,
        autoCleanupMinBackwardDuration: 15,
    };
}

/** hls.js の初期設定を生成する。durationCount はセグメント長に対する倍率。 */
export function getHlsLiveBufferConfig(profile: LiveBufferProfile, autoLevel: AutoLiveBufferLevel = 0) {
    const level = profile === 'auto' ? autoLevel : profile === 'stable' ? 2 : profile === 'low-latency' ? -1 : 0;
    return {
        lowLatencyMode: true,
        liveSyncDurationCount: level === 2 ? 10 : level === 1 ? 6 : level === -1 ? 2 : 3,
        liveMaxLatencyDurationCount: level === 2 ? 20 : level === 1 ? 15 : level === -1 ? 6 : 10,
        maxLiveSyncPlaybackRate: 1,
        fragLoadingMaxRetry: 2,
        fragLoadingRetryDelay: 200,
        manifestLoadingMaxRetry: 2,
        manifestLoadingRetryDelay: 200,
        backBufferLength: 30,
    };
}

/** Disk HLS is a normal segment playlist; do not let latency recovery jump a rewind back to LIVE. */
export function getHlsTimeshiftBufferConfig(
    profile: LiveBufferProfile,
    autoLevel: AutoLiveBufferLevel = 0,
    timeshiftEnabled = false,
) {
    const config = getHlsLiveBufferConfig(profile, autoLevel);
    if (timeshiftEnabled === false) return config;

    return {
        ...config,
        lowLatencyMode: false,
        // 30 分上限 / 3 秒セグメント (600 個) の保持窓を latency recovery の範囲に含める。
        liveMaxLatencyDurationCount: 602,
    };
}
