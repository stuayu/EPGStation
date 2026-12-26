export type RecordingStreamCloseReason =
    | 'scheduled-end'
    | 'boundary'
    | 'canceled'
    | 'tuner-handoff'
    | 'superseded'
    | 'obsolete'
    | 'teardown'
    | 'write-error'
    | 'quality-degraded'
    | 'reconnect-no-data'
    | 'process-shutdown'
    | null;

export type RecordingStreamEndDecision =
    'ignore' | 'scheduled-end' | 'boundary' | 'canceled' | 'tuner-handoff' | 'stream-ended' | 'failed' | 'reconnect';

export interface RecordingStreamEndPolicyInput {
    closeReason: RecordingStreamCloseReason;
    hasError: boolean;
    now: number;
    deadline: number;
    managedEnd: boolean;
    isCurrent: boolean;
    boundaryDecided: boolean;
    reconnectEnabled: boolean;
}

/** programId が無い、または service モードなら終了を録画側で管理する。 */
export const usesManagedEnd = (programId: number | null, programStreamMode: string): boolean =>
    programId === null || programStreamMode !== 'program';

/** 上流 close の理由と録画状態から、次の処理を純粋に決める。 */
export const decideRecordingStreamEnd = (input: RecordingStreamEndPolicyInput): RecordingStreamEndDecision => {
    if (!input.isCurrent) return 'ignore';
    if (
        input.closeReason === 'superseded' ||
        input.closeReason === 'obsolete' ||
        input.closeReason === 'teardown' ||
        input.closeReason === 'write-error' ||
        input.closeReason === 'process-shutdown'
    )
        return 'ignore';
    if (input.closeReason === 'scheduled-end') return 'scheduled-end';
    if (input.closeReason === 'boundary' || input.boundaryDecided) return 'boundary';
    if (input.closeReason === 'canceled') return 'canceled';
    if (input.closeReason === 'tuner-handoff') return 'tuner-handoff';
    if (input.now >= input.deadline) return 'scheduled-end';
    if (!input.managedEnd) return input.hasError ? 'failed' : 'stream-ended';
    if (!input.reconnectEnabled) return input.hasError ? 'failed' : 'stream-ended';
    return 'reconnect';
};

/** 再接続 attempt 番号に対応するバックオフ時間を返す。 */
export const getRecordingReconnectBackoffMs = (attempt: number): number =>
    BACKOFF_MS[Math.min(Math.max(0, Math.floor(attempt)), BACKOFF_MS.length - 1)];

export const BACKOFF_MS = [500, 1000, 2000, 5000] as const;
export const FIRST_DATA_TIMEOUT_MS = 10_000;
export const STABLE_MS = 30_000;
export const MAX_GAPS = 100;

export interface RecordingReconnectConfig {
    initialDelayMs: number;
    maxDelayMs: number;
    jitterPercent: number;
    firstDataTimeoutMs: number;
    stableMs: number;
    gapLimit: number;
    silenceTimeoutMs: number;
    qualityErrorPercent: number;
    backpressureTimeoutMs: number;
}

export function resolveRecordingReconnectConfig(value: unknown): RecordingReconnectConfig {
    const source = (value !== null && typeof value === 'object' ? value : {}) as Record<string, unknown>;
    const bounded = (key: string, fallback: number, min: number, max: number): number => {
        const v = source[key];
        return typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? Math.round(v) : fallback;
    };
    return {
        initialDelayMs: bounded('reconnectInitialDelayMs', 500, 100, 10000),
        maxDelayMs: bounded('reconnectMaxDelayMs', 5000, 100, 60000),
        jitterPercent: bounded('reconnectJitterPercent', 0, 0, 50),
        firstDataTimeoutMs: bounded('reconnectFirstDataTimeoutMs', FIRST_DATA_TIMEOUT_MS, 1000, 120000),
        stableMs: bounded('reconnectStableMs', STABLE_MS, 1000, 600000),
        gapLimit: bounded('reconnectGapLimit', MAX_GAPS, 1, 1000),
        qualityErrorPercent: bounded('streamQualityErrorPercent', 0, 0, 100),
        silenceTimeoutMs: bounded('streamSilenceTimeoutMs', 0, 0, 600000),
        backpressureTimeoutMs: bounded('writeBackpressureTimeoutMs', 0, 0, 600000),
    };
}

/** 既定の段階を保ち、ジッターを加えても最大待ち時間を超えない。 */
export function getConfiguredReconnectDelayMs(
    attempt: number,
    config: RecordingReconnectConfig,
    random: number = Math.random(),
): number {
    const index = Number.isFinite(attempt) ? Math.max(0, Math.floor(attempt)) : 0;
    const base = Math.min(config.maxDelayMs, index < 3 ? config.initialDelayMs * 2 ** index : config.maxDelayMs);
    const sample = Number.isFinite(random) ? Math.min(1, Math.max(0, random)) : 0.5;
    return Math.max(
        1,
        Math.min(config.maxDelayMs, Math.round(base * (1 + ((sample * 2 - 1) * config.jitterPercent) / 100))),
    );
}

/** 同じ共有元へ再接続する予約は待ち時間をそろえ、別チャンネルの再試行は分散する。 */
export function getSharedReconnectJitterSample(channelId: number, attempt: number): number {
    let hash = (channelId >>> 0) ^ Math.imul((Math.floor(channelId / 0x100000000) >>> 0) + 1, 0x9e3779b1);
    hash ^= Math.imul(attempt + 1, 0x85ebca6b);
    hash = Math.imul(hash ^ (hash >>> 16), 0x7feb352d);
    hash = Math.imul(hash ^ (hash >>> 15), 0x846ca68b);
    return ((hash ^ (hash >>> 16)) >>> 0) / 0xffffffff;
}
