export type UpcomingSort = 'toru' | 'startAt';
const DAY = 86_400_000;
const JST = 32_400_000;

export interface UpcomingRankableRow {
    key: string;
    startAt: number;
    toruCount: number | null;
    toruStale: boolean;
}

function dayAt(ms: number): number {
    return Math.floor((ms + JST) / DAY);
}

export function upcomingGroups<T extends UpcomingRankableRow>(
    rows: readonly T[],
    mode: UpcomingSort,
    limit: number,
    now: number,
): { day: number; label: string; rows: T[] }[] {
    const first = dayAt(now);
    const group = new Map<number, T[]>();
    for (const row of rows) {
        if (!Number.isFinite(row.startAt)) continue;
        const key = dayAt(row.startAt);
        const existing = group.get(key);
        if (existing) existing.push(row);
        else group.set(key, [row]);
    }
    let remaining = Math.max(0, Math.trunc(limit));
    const result: { day: number; label: string; rows: T[] }[] = [];
    const stableKey = (a: T, b: T): number => a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
    const currentCount = (item: T): number | null => {
        const n = item.toruCount;
        return item.toruStale || n === null || !Number.isFinite(n) || n < 0 ? null : n;
    };
    for (const day of [...group.keys()].sort((a, b) => a - b)) {
        if (remaining === 0) break;
        const items = group.get(day) ?? [];
        items.sort((a, b) => {
            if (mode === 'toru') {
                const ac = currentCount(a);
                const bc = currentCount(b);
                if (ac !== bc) {
                    if (ac === null) return 1;
                    if (bc === null) return -1;
                    return bc - ac;
                }
            }
            return a.startAt - b.startAt || stableKey(a, b);
        });
        const visible = items.slice(0, remaining);
        remaining -= visible.length;
        const shortDate = new Date(day * DAY).toISOString().slice(5, 10).replace('-', '/');
        result.push({
            day,
            label: day === first ? `今日 ${shortDate}` : day === first + 1 ? `明日 ${shortDate}` : shortDate,
            rows: visible,
        });
    }
    return result;
}
