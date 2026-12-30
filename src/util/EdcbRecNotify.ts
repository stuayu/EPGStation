/**
 * EDCB の録画結果のうち、新しく増えた失敗・注意を選んで通知用の内容にする。副作用がなく、テストしやすいよう独立させている
 */

export interface EdcbRecNotifyItem {
    id: number;
    title: string;
    startAt: number;
    endAt: number;
    stationName: string;
    statusLabel: string;
    comment: string;
    level: 'info' | 'warn' | 'error';
    drops: number;
    scrambles: number;
}

export interface EdcbRecNotifyPick {
    /** 通知する録画結果 (古い順) */
    notable: EdcbRecNotifyItem[];
    /** 次回の基準にする ID (これまでに見た最大の ID) */
    nextBaseline: number;
}

/** 古い結果を後から通知しないため、開始がこの時間より前のものは通知しない (ms) */
export const EDCB_REC_NOTIFY_WINDOW_MS = 24 * 60 * 60 * 1000;
/** 1 回に通知する件数の上限 (一度に大量の失敗が見つかっても通知を溢れさせない) */
export const EDCB_REC_NOTIFY_MAX = 10;

/**
 * 基準の ID より新しい失敗・注意を選ぶ。基準が null (初回) のときは何も通知せず、今の最大 ID を基準にする
 * (起動のたびに過去の失敗を通知しないため)。EDCB の録画結果の ID は増える一方なので ID で新旧を判定する
 * @param items: readonly EdcbRecNotifyItem[]
 * @param baseline: number | null
 * @param now: number
 * @return EdcbRecNotifyPick
 */
export const pickNewEdcbRecFailures = (
    items: readonly EdcbRecNotifyItem[],
    baseline: number | null,
    now: number,
): EdcbRecNotifyPick => {
    const maxId = items.reduce((max, item) => Math.max(max, item.id), baseline ?? 0);
    if (baseline === null) {
        return { notable: [], nextBaseline: maxId };
    }
    const notable = items
        .filter(item => item.id > baseline && item.level !== 'info' && item.startAt >= now - EDCB_REC_NOTIFY_WINDOW_MS)
        .sort((a, b) => a.id - b.id)
        .slice(0, EDCB_REC_NOTIFY_MAX);

    return { notable, nextBaseline: maxId };
};

/**
 * 通知の内容 (通知の仕組みが名前を見出しに、残りを項目に出す)
 * @param item: EdcbRecNotifyItem
 * @return Record<string, unknown>
 */
export const buildEdcbRecNotifyPayload = (item: EdcbRecNotifyItem): Record<string, unknown> => {
    const payload: Record<string, unknown> = {
        name: item.title,
        station: item.stationName,
        status: item.statusLabel,
        comment: item.comment,
        startAt: new Date(item.startAt).toISOString(),
    };
    if (item.drops > 0 || item.scrambles > 0) {
        payload.drops = item.drops;
        payload.scrambles = item.scrambles;
    }

    return payload;
};
