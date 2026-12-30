import { normalizeDownloadShareIp } from './DownloadShareSecurityUtil';

export interface DownloadShareLimits {
    expiresAt: number;
    ipWindowMs: number;
    maxUniqueIps: number;
    requestWindowMs: number;
    maxRequests: number;
    maxTotalRequests?: number;
    maxDownloadStarts: number;
    maxConcurrent: number;
    maxBytes: number;
    maxMbps?: number;
}

export type RevocationReason =
    'expired' | 'uniqueIps' | 'downloadStarts' | 'bytes' | 'manual' | 'totalRequests' | 'fileChanged';
export type DenialReason =
    RevocationReason | 'requestRate' | 'concurrency' | 'globalConcurrency' | 'invalidIp' | 'invalidSession';
export type PolicyDecision = { allowed: true } | { allowed: false; reason: DenialReason; revoked: boolean };

/**
 * 共有リンク1件の判定状態。ルートに接続する際は同一リンクのロック/DBトランザクション内で
 * 更新し、永続化すること。セッションIDはサーバ側で管理しクライアント申告を信用しない。
 * 転送の中断・再起動時の復旧・実際のストリーム切断は呼び出し側の責務。
 */
export interface DownloadSharePolicyState {
    revoked: RevocationReason | null;
    ipLastSeen: Map<string, number>;
    requests: number[];
    totalRequests: number;
    rangeLastSeen: Map<string, number>;
    downloadStarts: number;
    reservedBytes: number;
    sentBytes: number;
    active: Map<string, number>;
}

export const createDownloadSharePolicyState = (): DownloadSharePolicyState => ({
    revoked: null,
    ipLastSeen: new Map(),
    requests: [],
    totalRequests: 0,
    rangeLastSeen: new Map(),
    downloadStarts: 0,
    reservedBytes: 0,
    sentBytes: 0,
    active: new Map(),
});

export const validateDownloadShareLimits = (limits: DownloadShareLimits): void => {
    const maximums: Record<Exclude<keyof DownloadShareLimits, 'maxMbps'>, number> = {
        expiresAt: Number.MAX_SAFE_INTEGER,
        ipWindowMs: 30 * 24 * 60 * 60 * 1000,
        maxUniqueIps: 128,
        requestWindowMs: 24 * 60 * 60 * 1000,
        maxRequests: 1000,
        maxTotalRequests: 1000000,
        maxDownloadStarts: 10000,
        maxConcurrent: 32,
        maxBytes: Number.MAX_SAFE_INTEGER,
    };
    if (
        limits.maxMbps !== undefined &&
        (!Number.isSafeInteger(limits.maxMbps) || limits.maxMbps < 0 || limits.maxMbps > 10000)
    ) {
        throw new Error('InvalidDownloadShareLimits');
    }
    for (const key of Object.keys(maximums) as (keyof typeof maximums)[]) {
        const value = key === 'maxTotalRequests' ? (limits[key] ?? 1000) : limits[key];
        if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0 || value > (maximums[key] ?? 0)) {
            throw new Error('InvalidDownloadShareLimits');
        }
    }
};

const allow = (): PolicyDecision => ({ allowed: true });
const deny = (reason: DenialReason, revoked = false): PolicyDecision => ({ allowed: false, reason, revoked });

export const revokeDownloadShare = (state: DownloadSharePolicyState, reason: RevocationReason): PolicyDecision => {
    state.revoked ??= reason;
    return deny(state.revoked, true);
};

export const checkDownloadShareStatus = (
    state: DownloadSharePolicyState,
    limits: DownloadShareLimits,
    now: number,
): PolicyDecision => {
    if (state.revoked !== null) return deny(state.revoked, true);
    if (now >= limits.expiresAt) return revokeDownloadShare(state, 'expired');
    return allow();
};

/** IPv6 /64 を同一ネットワークとして計数し、一時アドレスの変更による誤検知を減らす。 */
export const downloadShareIpGroup = (ip: string): string | null => {
    const normalized = normalizeDownloadShareIp(ip);
    if (normalized === null || !normalized.includes(':')) return normalized;
    const halves = normalized.split('::');
    const left = halves[0] === '' ? [] : halves[0].split(':');
    const right = !halves[1] ? [] : halves[1].split(':');
    const words = [...left, ...Array(8 - left.length - right.length).fill('0'), ...right];
    return words.slice(0, 4).join(':') + '::/64';
};

/** 有効なトークンの GET/HEAD のみ呼ぶ。不正トークンで個別の共有を失効させない。 */
export const countDownloadShareRequest = (
    state: DownloadSharePolicyState,
    limits: DownloadShareLimits,
    now: number,
    clientIp: string,
): PolicyDecision => {
    const status = checkDownloadShareStatus(state, limits, now);
    if (!status.allowed) return status;
    const ip = downloadShareIpGroup(clientIp);
    if (ip === null) return deny('invalidIp');
    if (state.totalRequests >= (limits.maxTotalRequests ?? 1000)) return revokeDownloadShare(state, 'totalRequests');
    state.totalRequests++;
    for (const [key, seen] of state.ipLastSeen) {
        if (seen <= now - limits.ipWindowMs) state.ipLastSeen.delete(key);
    }
    state.requests = state.requests.filter(time => time > now - limits.requestWindowMs);
    if (!state.ipLastSeen.has(ip) && state.ipLastSeen.size >= limits.maxUniqueIps) {
        return revokeDownloadShare(state, 'uniqueIps');
    }
    state.ipLastSeen.set(ip, now);
    if (state.requests.length >= limits.maxRequests) return deny('requestRate');
    state.requests.push(now);
    return allow();
};

/**
 * 実際の転送を開始する前に予約する。HEAD は呼ばない。
 * Range/再試行の論理的なダウンロード開始判定はサーバ側で行い、新規のときだけ true。
 */
export const beginDownloadShareTransfer = (
    state: DownloadSharePolicyState,
    limits: DownloadShareLimits,
    now: number,
    sessionId: string,
    isNewDownload: boolean,
): PolicyDecision => {
    const status = checkDownloadShareStatus(state, limits, now);
    if (!status.allowed) return status;
    if (!sessionId || state.active.has(sessionId)) return deny('invalidSession');
    if (state.active.size >= limits.maxConcurrent) return deny('concurrency');
    if (isNewDownload && state.downloadStarts >= limits.maxDownloadStarts) {
        return revokeDownloadShare(state, 'downloadStarts');
    }
    if (isNewDownload) state.downloadStarts++;
    state.active.set(sessionId, 0);
    return allow();
};

/** HTTP Range の分割/再開は同じ IP グループの10分間の転送を一つの論理開始として扱う。
 * 通常 GET は常に新規。初回の非ゼロ Range も開始に含める。 */
export const beginDownloadShareHttpTransfer = (
    state: DownloadSharePolicyState,
    limits: DownloadShareLimits,
    now: number,
    sessionId: string,
    clientIp: string,
    isRange: boolean,
): PolicyDecision => {
    const group = downloadShareIpGroup(clientIp);
    if (group === null) return deny('invalidIp');
    for (const [key, seen] of state.rangeLastSeen) {
        if (seen <= now - 600000) state.rangeLastSeen.delete(key);
    }
    const isNew = !isRange || !state.rangeLastSeen.has(group);
    const result = beginDownloadShareTransfer(state, limits, now, sessionId, isNew);
    if (result.allowed) {
        if (!state.rangeLastSeen.has(group) && state.rangeLastSeen.size >= 128) {
            const oldest = [...state.rangeLastSeen].sort((a, b) => a[1] - b[1])[0];
            state.rangeLastSeen.delete(oldest[0]);
        }
        state.rangeLastSeen.set(group, now);
    }
    return result;
};

/** 書き込み前にチャンクのバイトを予約し、並行転送による上限突破を防ぐ。 */
export const reserveDownloadShareBytes = (
    state: DownloadSharePolicyState,
    limits: DownloadShareLimits,
    now: number,
    sessionId: string,
    bytes: number,
): PolicyDecision => {
    const status = checkDownloadShareStatus(state, limits, now);
    if (!status.allowed) return status;
    const reserved = state.active.get(sessionId);
    if (reserved === undefined) return deny('invalidSession');
    if (!Number.isSafeInteger(bytes) || bytes < 0) throw new Error('InvalidDownloadShareByteCount');
    if (bytes > limits.maxBytes - state.sentBytes - state.reservedBytes) {
        return revokeDownloadShare(state, 'bytes');
    }
    state.active.set(sessionId, reserved + bytes);
    state.reservedBytes += bytes;
    return allow();
};

/** 送信できたバイト数を確定する。ネットワーク上の受信完了までは保証しない。 */
export const commitDownloadShareBytes = (state: DownloadSharePolicyState, sessionId: string, bytes: number): void => {
    const reserved = state.active.get(sessionId);
    if (reserved === undefined || !Number.isSafeInteger(bytes) || bytes < 0 || bytes > reserved) {
        throw new Error('InvalidDownloadShareByteCommit');
    }
    state.active.set(sessionId, reserved - bytes);
    state.reservedBytes -= bytes;
    state.sentBytes += bytes;
};

/** 切断/完了時に未送信の予約を解放する。複数回呼ばれても二重減算しない。 */
export const endDownloadShareTransfer = (state: DownloadSharePolicyState, sessionId: string): void => {
    const reserved = state.active.get(sessionId);
    if (reserved === undefined) return;
    state.reservedBytes -= reserved;
    state.active.delete(sessionId);
};
