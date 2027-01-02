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
        // 追従は前方が MaxLatency を超えると末尾の MinRemain 手前へシークする。
        // 0.5 秒まで詰めると次の受信の遅れで停止するため、低遅延以外は 1.5 秒残す。
        liveBufferLatencyMinRemain: level === 2 ? 8 : level === 1 ? 4 : level === -1 ? 0.5 : 1.5,
        liveBufferLatencyMaxLatency: level === 2 ? 15 : level === 1 ? 8 : level === -1 ? 1.5 : 4,
        autoCleanupSourceBuffer: true,
        autoCleanupMaxBackwardDuration: 30,
        autoCleanupMinBackwardDuration: 15,
    };
}

/** hls.js の遅延は秒で指定し、GOP / TARGETDURATION に依存させない。 */
export function getHlsLiveBufferConfig(profile: LiveBufferProfile, autoLevel: AutoLiveBufferLevel = 0) {
    const level = profile === 'auto' ? autoLevel : profile === 'stable' ? 2 : profile === 'low-latency' ? -1 : 0;
    return {
        lowLatencyMode: true,
        liveSyncDuration: level === 2 ? 6 : level === 1 ? 3 : level === -1 ? 1 : 1.8,
        liveMaxLatencyDuration: level === 2 ? 10 : level === 1 ? 9 : level === -1 ? 4 : 6,
        // 停滞時の余裕は auto が管理する。hls.js の暗黙加算と二重調整しない。
        liveSyncOnStallIncrease: 0,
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
    targetDuration = 3,
) {
    const config = getHlsLiveBufferConfig(profile, autoLevel);
    if (timeshiftEnabled === false) return config;
    const segmentSeconds = Number.isFinite(targetDuration) && targetDuration > 0 ? targetDuration : 3;
    const syncSegments = profile === 'stable' || (profile === 'auto' && autoLevel === 2)
        ? 10
        : profile === 'auto' && autoLevel === 1 ? 6 : profile === 'low-latency' ? 2 : 3;

    return {
        ...config,
        lowLatencyMode: false,
        // 従来の Count 指定を実際の TARGETDURATION から秒換算する。
        // 自動生成は3秒、手書きcmdのセグメント長もプレイリスト受信時に反映する。
        liveSyncDuration: syncSegments * segmentSeconds,
        liveMaxLatencyDuration: 602 * segmentSeconds,
    };
}

export interface HlsLivePlaylistDetails {
    targetduration?: number;
    holdBack?: number;
    partHoldBack?: number;
    partList?: readonly unknown[] | null;
}

/** RFC 8216 §6.3.3 の通常HLSと、LL-HLSの PART-HOLD-BACK を区別する。 */
export function getHlsSafeLiveLatencyConfig(
    config: { liveSyncDuration: number; liveMaxLatencyDuration: number; lowLatencyMode: boolean },
    details: HlsLivePlaylistDetails = {},
) {
    const positive = (value: number | undefined): number => typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
    const partHoldBack = positive(details.partHoldBack);
    const hasUsableParts = config.lowLatencyMode && (details.partList?.length ?? 0) > 0 && partHoldBack > 0;
    const targetDuration = positive(details.targetduration);
    const minimum = hasUsableParts ? partHoldBack : Math.max(3 * targetDuration, positive(details.holdBack));
    const liveSyncDuration = Math.max(config.liveSyncDuration, minimum);
    return {
        liveSyncDuration,
        liveMaxLatencyDuration: Math.max(config.liveMaxLatencyDuration, liveSyncDuration + 1),
        // 目標遅延だけでは、完成1本の起動時に必要な距離を確保できない。
        initialLiveManifestSize: hasUsableParts || targetDuration === 0 ? 1 : Math.ceil(minimum / targetDuration),
    };
}
