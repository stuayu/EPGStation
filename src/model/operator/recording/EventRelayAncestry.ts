const MAX_RAW_LEN = 1024;
const MAX_ENTRIES = 32;

/** リレー予約に永続化する祖先 ID の一覧。循環・異常値・過長な連鎖は拒否する。 */
export function buildRelayAncestry(
    parent: { programId: number | null; relayAncestorProgramIds?: string | null },
    targetProgramId: number,
): string | null {
    const pid = parent.programId;
    if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0) return null;
    if (!Number.isSafeInteger(targetProgramId) || targetProgramId <= 0 || pid === targetProgramId) return null;

    const raw = parent.relayAncestorProgramIds;
    const ids: number[] = [];
    if (raw != null) {
        if (typeof raw !== 'string' || raw.length > MAX_RAW_LEN) return null;
        let parsed: unknown;
        try {
            parsed = JSON.parse(raw);
        } catch {
            return null;
        }
        if (!Array.isArray(parsed) || parsed.length >= MAX_ENTRIES) return null;
        const seen = new Set<number>();
        for (const v of parsed) {
            if (typeof v !== 'number' || !Number.isSafeInteger(v) || v <= 0) return null;
            if (v === targetProgramId || v === pid || seen.has(v)) return null;
            seen.add(v);
            ids.push(v);
        }
    }
    ids.push(pid);
    return JSON.stringify(ids);
}
