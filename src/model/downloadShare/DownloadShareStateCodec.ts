import DownloadShare from '../../db/entities/DownloadShare';
import {
    DownloadShareLimits,
    DownloadSharePolicyState,
    RevocationReason,
    validateDownloadShareLimits,
} from '../../util/DownloadSharePolicy';

const corrupt = (): never => {
    throw new Error('InvalidDownloadShareState');
};
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const count = (v: unknown, maximum = Number.MAX_SAFE_INTEGER): number =>
    typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= maximum ? v : corrupt();
const pairs = (v: unknown, maximum: number, maxKeyLength: number): Map<string, number> => {
    if (!Array.isArray(v) || v.length > maximum) return corrupt();
    const result = new Map<string, number>();
    for (const item of v) {
        if (
            !Array.isArray(item) ||
            item.length !== 2 ||
            typeof item[0] !== 'string' ||
            !item[0] ||
            item[0].length > maxKeyLength ||
            result.has(item[0])
        )
            return corrupt();
        result.set(item[0], count(item[1]));
    }
    return result;
};
const reasons: ReadonlySet<string> = new Set([
    'expired',
    'uniqueIps',
    'downloadStarts',
    'bytes',
    'manual',
    'totalRequests',
    'fileChanged',
]);

export const encodeDownloadShareState = (state: DownloadSharePolicyState): string =>
    JSON.stringify({
        ipLastSeen: [...state.ipLastSeen],
        requests: state.requests,
        totalRequests: state.totalRequests,
        rangeLastSeen: [...state.rangeLastSeen],
        downloadStarts: state.downloadStarts,
        reservedBytes: state.reservedBytes,
        sentBytes: state.sentBytes,
        active: [...state.active],
    });

/** DB の不整合時に空の状態で続行しない (fail closed)。 */
export const decodeDownloadShareState = (
    row: DownloadShare,
): {
    limits: DownloadShareLimits;
    state: DownloadSharePolicyState;
} => {
    const rawLimits: unknown = JSON.parse(row.limitsJson);
    if (!isRecord(rawLimits)) return corrupt();
    const limits = rawLimits as unknown as DownloadShareLimits;
    validateDownloadShareLimits(limits);
    if (Number(row.expiresAt) !== limits.expiresAt) return corrupt();
    const raw: unknown = JSON.parse(row.stateJson);
    if (!isRecord(raw)) return corrupt();
    const ipLastSeen = pairs(raw.ipLastSeen, limits.maxUniqueIps, 64);
    const active = pairs(raw.active, limits.maxConcurrent, 128);
    const requests = raw.requests;
    if (!Array.isArray(requests) || requests.length > limits.maxRequests) return corrupt();
    const revoked = row.revokedReason;
    if ((row.revokedAt === null) !== (revoked === null) || (revoked !== null && !reasons.has(revoked)))
        return corrupt();
    const state: DownloadSharePolicyState = {
        revoked: revoked as RevocationReason | null,
        ipLastSeen,
        requests: requests.map(value => count(value)),
        totalRequests: count(raw.totalRequests ?? requests.length, limits.maxTotalRequests ?? 1000),
        rangeLastSeen: pairs(raw.rangeLastSeen ?? [], 128, 64),
        downloadStarts: count(raw.downloadStarts, limits.maxDownloadStarts),
        reservedBytes: count(raw.reservedBytes, limits.maxBytes),
        sentBytes: count(raw.sentBytes, limits.maxBytes),
        active,
    };
    let total = 0;
    for (const value of active.values()) {
        if (value > limits.maxBytes - total) return corrupt();
        total += value;
    }
    if (total !== state.reservedBytes || state.sentBytes > limits.maxBytes - total) return corrupt();
    return { limits, state };
};
