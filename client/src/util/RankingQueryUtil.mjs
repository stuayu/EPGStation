/**
 * 人気番組ランキング (/ranking) の条件を API クエリへ変換する純粋関数。
 * 絞り込みとソートは必ずサーバ側で行う (取得済みページだけを並び替えない)。
 */

export const RANKING_PAGE_SIZE = 20;
export const RANKING_MAX_ITEMS = 100;

export const RANKING_RANGES = Object.freeze(['today', 'tomorrow', '3days', 'week']);
export const RANKING_SORTS = Object.freeze(['popularity', 'toruCount', 'startAt']);
export const RANKING_RESERVATION_FILTERS = Object.freeze(['reserved', 'unreserved', 'conflict', 'skipped', 'duplicate']);

const DAY_MS = 24 * 60 * 60 * 1000;

/** 初期条件: 今後1週間、総合、人気度順、全予約状態 (予約済みを含む)、放送中を含む */
export const DEFAULT_RANKING_FILTER = Object.freeze({
    range: 'week',
    groupId: null,
    regionId: null,
    sort: 'toruCount',
    genre: null,
    isFree: null,
    includeOnAir: true,
    groupBroadcasts: true,
    reservations: Object.freeze([...RANKING_RESERVATION_FILTERS]),
});

/**
 * 期間の開始・終了時刻を求める
 * - today / 3days / week: 現在時刻から
 * - tomorrow: 翌日 0 時から 1 日分
 * @param {string} range RANKING_RANGES のいずれか
 * @param {number} now ms
 * @return {{ startAt: number, endAt: number }}
 */
export function resolveRankingRange(range, now) {
    if (range === 'tomorrow') {
        const d = new Date(now);
        d.setHours(0, 0, 0, 0);
        const startAt = d.getTime() + DAY_MS;
        return { startAt, endAt: startAt + DAY_MS };
    }
    const days = range === 'today' ? 1 : range === '3days' ? 3 : 7;
    const endDate = new Date(now);
    if (range === 'today') {
        endDate.setHours(24, 0, 0, 0);
        return { startAt: now, endAt: endDate.getTime() };
    }
    return { startAt: now, endAt: now + days * DAY_MS };
}

/**
 * 条件を正規化する (不正な値は既定値へ戻す)
 * @param {object} filter
 * @return {object} RankingFilter
 */
export function normalizeRankingFilter(filter) {
    const base = { ...DEFAULT_RANKING_FILTER };
    if (!filter || typeof filter !== 'object') return { ...base, reservations: [...base.reservations] };
    const result = { ...base, reservations: [...base.reservations] };
    if (RANKING_RANGES.includes(filter.range)) result.range = filter.range;
    if (filter.groupId === 1 || filter.groupId === 2 || filter.groupId === 5) result.groupId = filter.groupId;
    if (Number.isInteger(filter.regionId) && filter.regionId >= 0) result.regionId = filter.regionId;
    if (RANKING_SORTS.includes(filter.sort)) result.sort = filter.sort;
    if (Number.isInteger(filter.genre) && filter.genre >= 0 && filter.genre <= 15) result.genre = filter.genre;
    if (filter.isFree === true || filter.isFree === false) result.isFree = filter.isFree;
    if (typeof filter.includeOnAir === 'boolean') result.includeOnAir = filter.includeOnAir;
    if (typeof filter.groupBroadcasts === 'boolean') result.groupBroadcasts = filter.groupBroadcasts;
    if (Array.isArray(filter.reservations)) {
        result.reservations = RANKING_RESERVATION_FILTERS.filter(v => filter.reservations.includes(v));
    }
    return result;
}

/**
 * ランキング API のクエリを作る
 * @param {object} filter 正規化前でも可
 * @param {number} now ms
 * @param {number} offset 0 以上
 * @param {number} limit 1〜RANKING_PAGE_SIZE
 * @return {object} GET /api/schedules/toru-ranking の query
 */
export function buildRankingQuery(filter, now, offset, limit = RANKING_PAGE_SIZE) {
    const f = normalizeRankingFilter(filter);
    const range = resolveRankingRange(f.range, now);
    const query = {
        startAt: range.startAt,
        endAt: range.endAt,
        sort: f.sort,
        includeOnAir: f.includeOnAir,
        reservation: f.reservations.join(','),
        groupBroadcasts: f.groupBroadcasts,
        offset: Math.max(0, Math.min(RANKING_MAX_ITEMS - 1, Math.trunc(offset))),
        limit: Math.max(1, Math.min(RANKING_PAGE_SIZE, Math.trunc(limit))),
    };
    if (f.groupId !== null) query.groupId = f.groupId;
    if (f.regionId !== null) query.regionId = f.regionId;
    if (f.genre !== null) query.genre = f.genre;
    if (f.isFree !== null) query.isFree = f.isFree;
    return query;
}

/**
 * 次に読み込む件数を求める。最大 RANKING_MAX_ITEMS を超えない
 * @param {number} loaded 取得済みの件数
 * @param {number} total サーバが返した総件数 (不明なら null)
 * @return {number} 次の offset。読み込めないなら -1
 */
export function nextRankingOffset(loaded, total) {
    if (loaded >= RANKING_MAX_ITEMS) return -1;
    if (typeof total === 'number' && loaded >= total) return -1;
    return loaded;
}

/**
 * 人気度 (トル数) の生値を比較する場合の注意文言が必要か。
 * 放送波や地域をまたぐ場合は生のトル数は直接比べられない
 * @param {object} filter
 * @return {boolean}
 */
export function needsCrossRegionNotice(filter) {
    const f = normalizeRankingFilter(filter);
    return f.groupId === null || f.regionId === null;
}
