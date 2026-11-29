/**
 * 取得済みトル数の共有キャッシュ (番組表・検索・予約・録画・視聴で共通)。
 *
 * - 値が無い (get が undefined) = 未取得。0 トルとは別物として扱う。
 * - 取得要求の結果に含まれなかった番組は「照合できなかった」として記録し、
 *   unmatchedRetryMs の間は同じ番組を繰り返し問い合わせない。
 * - 通信失敗時は merge を呼ばないので、既存の値は消えない。
 */

const HOUR_MS = 60 * 60 * 1000;
export const TORU_CACHE_DEFAULT_STALE_MS = 6 * HOUR_MS;
export const TORU_CACHE_DEFAULT_UNMATCHED_RETRY_MS = 15 * 60 * 1000;

export class ToruCountCache {
    /**
     * @param {{ staleAfterMs?: number, unmatchedRetryMs?: number }} [options]
     */
    constructor(options = {}) {
        this.staleAfterMs = typeof options.staleAfterMs === 'number' ? options.staleAfterMs : TORU_CACHE_DEFAULT_STALE_MS;
        this.unmatchedRetryMs = typeof options.unmatchedRetryMs === 'number' ? options.unmatchedRetryMs : TORU_CACHE_DEFAULT_UNMATCHED_RETRY_MS;
        /** @type {Map<number, { item: object, fetchedAt: number }>} */
        this.entries = new Map();
        /** @type {Map<number, number>} programId -> 照合できなかった時刻 */
        this.unmatched = new Map();
    }

    /**
     * 取得結果を取り込む。requestedIds のうち items に無い番組は照合不能として記録する。
     * @param {object[]} items ToruCountItem[]
     * @param {number[]} requestedIds 今回問い合わせた番組 ID
     * @param {number} now 現在時刻 (ms)
     */
    merge(items, requestedIds, now) {
        const returned = new Set();
        for (const item of items) {
            if (!item || !Number.isInteger(item.programId)) continue;
            returned.add(item.programId);
            this.entries.set(item.programId, { item, fetchedAt: now });
            this.unmatched.delete(item.programId);
        }
        for (const id of requestedIds) {
            if (returned.has(id)) continue;
            this.unmatched.set(id, now);
        }
    }

    /**
     * 取得済みのトル数を返す。未取得なら undefined
     * @param {number} programId
     * @return {object | undefined}
     */
    get(programId) {
        const entry = this.entries.get(programId);
        return entry === undefined ? undefined : entry.item;
    }

    /**
     * 照合できなかった番組か (再試行間隔内なら true)
     * @param {number} programId
     * @param {number} now
     * @return {boolean}
     */
    isUnmatched(programId, now) {
        const at = this.unmatched.get(programId);
        return at !== undefined && now - at < this.unmatchedRetryMs;
    }

    /**
     * 問い合わせが必要な番組 ID を返す (取得済み・照合不能の再試行待ちを除く)。重複は除く
     * @param {number[]} programIds
     * @param {number} now
     * @return {number[]}
     */
    missingIds(programIds, now) {
        const result = [];
        const seen = new Set();
        for (const id of programIds) {
            if (seen.has(id)) continue;
            seen.add(id);
            if (this.entries.has(id) || this.isUnmatched(id, now)) continue;
            result.push(id);
        }
        return result;
    }

    /**
     * 古い可能性があるか (サーバ側 stale フラグ、または取得からの経過時間)
     * @param {number} programId
     * @param {number} now
     * @return {boolean} 値が無ければ false (未取得は stale ではなく未取得)
     */
    isStale(programId, now) {
        const entry = this.entries.get(programId);
        if (entry === undefined) return false;
        return entry.item.stale === true || now - entry.fetchedAt > this.staleAfterMs;
    }

    /**
     * 全件を破棄する (ログアウト・機能無効化時)
     */
    clear() {
        this.entries.clear();
        this.unmatched.clear();
    }

    /**
     * 取得済みの番組 ID 一覧
     * @return {number[]}
     */
    keys() {
        return [...this.entries.keys()];
    }

    /**
     * 取得済みの番組数
     * @return {number}
     */
    get size() {
        return this.entries.size;
    }
}
