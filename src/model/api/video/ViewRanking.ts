import type { RecordedViewCountRow } from '../../db/IWatchHistoryDB';

export interface ViewRankingPage {
    offset: number;
    limit: number;
}

export interface RankedViewCount {
    // 順位 (1 始まり)。同じ回数は同順位にし、次の順位は飛ばす (1, 2, 2, 4 …)
    rank: number;
    recordedId: number;
    viewCount: number;
}

/**
 * 視聴完了回数の集計を順位付けして 1 ページ分を切り出す。
 * 順序は 回数の多い順 → 最後に見た新しい順 → 録画 ID の大きい順 で固定する (同じ入力なら同じ順位)。
 * 順位は全件に対して付けてから切り出すため、ページ境界をまたいでも順位が変わらない。
 * @param rows: 録画ごとの集計 (回数 0 は含まれていない前提)
 * @param page: 取り出すページ
 * @return total は全件数、items は指定ページの順位付きの行
 */
export function rankViewCounts(
    rows: RecordedViewCountRow[],
    page: ViewRankingPage,
): { total: number; items: RankedViewCount[] } {
    const sorted = [...rows].sort(
        (a, b) => b.viewCount - a.viewCount || b.lastViewedAt - a.lastViewedAt || b.recordedId - a.recordedId,
    );

    const ranked: RankedViewCount[] = [];
    sorted.forEach((row, index) => {
        const prev = ranked[ranked.length - 1];
        const rank = prev !== undefined && prev.viewCount === row.viewCount ? prev.rank : index + 1;
        ranked.push({ rank, recordedId: row.recordedId, viewCount: row.viewCount });
    });

    return {
        total: ranked.length,
        items: ranked.slice(page.offset, page.offset + page.limit),
    };
}
