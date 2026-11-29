export interface SeekIndexEntry {
    offset: number;
    timeMs: number;
    epoch: number;
    kind: 'idr' | 'cra' | 'i';
}

export default class KeyframeIndexLookup {
    /** 指定時刻以前の最後のランダムアクセスポイントを返す。 */
    public static find<T extends SeekIndexEntry>(entries: readonly T[], timeMs: number): T | null {
        if (entries.length === 0) return null;
        let low = 0;
        let high = entries.length;
        while (low < high) {
            const mid = Math.floor((low + high) / 2);
            if (entries[mid].timeMs <= timeMs) low = mid + 1;
            else high = mid;
        }
        return entries[Math.max(0, low - 1)];
    }
}
