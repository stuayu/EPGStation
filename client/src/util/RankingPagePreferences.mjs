import { DEFAULT_RANKING_FILTER, RANKING_RANGES, normalizeRankingFilter } from './RankingQueryUtil.mjs';

const DAY = 86_400_000;
const JST = 32_400_000;

/** Toru regions are the terrestrial service ID's ARIB area code, not JIS prefecture numbers. */
const labels = [
    '北海道・札幌','北海道・函館','北海道・旭川','北海道・帯広','北海道・釧路','北海道・北見','北海道・室蘭',
    '宮城','秋田','山形','岩手','福島','青森','首都圏・東京','関東・神奈川','関東・群馬','関東・茨城','関東・千葉',
    '関東・栃木','関東・埼玉','長野','新潟','山梨','中京・愛知','石川','静岡','福井','富山','中京・三重','中京・岐阜',
    '関西・大阪','関西・京都','関西・兵庫','関西・和歌山','関西・奈良','関西・滋賀','広島','岡山','鳥取','島根',
    '山口','愛媛','香川','徳島','高知','福岡','熊本','長崎','鹿児島','宮崎','大分','佐賀','沖縄',
];
export const rankingRegionLabel = id => id === null ? '全受信地域' :
    (['首都圏 (関東広域)','関西 (近畿広域)','中京広域','北海道','岡山・香川','鳥取・島根'][id - 1] ??
        labels[id - 10] ?? `名称未登録 (ID: ${id})`);

export function rankingStorageKey(scope) {
    return scope === null ? null : 'epgs.ranking.filter.v1:' + scope;
}

export function restoreRankingPageFilter(storage, key, query) {
    let saved = null;
    try {
        if (key !== null && storage !== null) saved = JSON.parse(storage.getItem(key) ?? 'null');
    } catch { /* unavailable or corrupt: use the initial default */ }
    const range = RANKING_RANGES.includes(saved?.range) ? saved.range : 'today';
    const restored = normalizeRankingFilter({ ...DEFAULT_RANKING_FILTER, ...saved, range });
    if (RANKING_RANGES.includes(query?.range)) restored.range = query.range;
    if (query?.regionId === 'all') restored.regionId = null;
    else if (typeof query?.regionId === 'string' && /^\d{1,5}$/.test(query.regionId)) restored.regionId = Number(query.regionId);
    return restored;
}

export function saveRankingPageFilter(storage, key, filter, query) {
    if (key === null || storage === null) return;
    try {
        if (filter === null) {
            storage.removeItem(key);
            return;
        }
        const next = normalizeRankingFilter(filter);
        // A deep link is a temporary view, not permission to overwrite those preferences.
        const old = restoreRankingPageFilter(storage, key, {});
        if (RANKING_RANGES.includes(query?.range)) next.range = old.range;
        if (query?.regionId === 'all' || (typeof query?.regionId === 'string' && /^\d{1,5}$/.test(query.regionId))) next.regionId = old.regionId;
        storage.setItem(key, JSON.stringify(next));
    } catch { /* selection still applies for this visit */ }
}

export const rankingJapanDay = now => Math.floor((now + JST) / DAY) * DAY - JST;

export function rankingPageCalendarRange(range, now) {
    if (range === 'today') return { startAt: now, endAt: rankingJapanDay(now) + DAY };
    if (range === 'tomorrow') return { startAt: rankingJapanDay(now) + DAY, endAt: rankingJapanDay(now) + 2 * DAY };
    return null;
}
