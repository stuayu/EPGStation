import type { DlnaItemView } from '../model/api/dlna/DlnaTypes';
import { getDefaultResourceIndex, getMoveBlockReason } from './DlnaItemUtil';

/**
 * 機器のコンテンツ一覧の絞り込み・並べ替え・選択を行う純粋関数群。
 * 絞り込みは読み込み済みの行だけを対象にする (pydtcpip TUI と同じ。機器へ問い合わせ直さない)。
 */

/** 並べ替えの基準 */
export type DlnaSortKey = 'date' | 'title' | 'size' | 'copy';

/** 並べ替えの向き */
export type DlnaSortOrder = 'asc' | 'desc';

/**
 * 検索語・タイトルを比べるための正規化。全角半角・大文字小文字の差を無視する (TUI の絞り込みと同じ)
 * @param text: string
 * @return string
 */
export const normalizeSearchText = (text: string): string => {
    return text.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim();
};

/**
 * タイトルの絞り込み。空の検索語は全件を返す
 * @param items: DlnaItemView[]
 * @param keyword: string
 * @return DlnaItemView[]
 */
export const filterDlnaItems = (items: DlnaItemView[], keyword: string): DlnaItemView[] => {
    const query = normalizeSearchText(keyword);
    if (query === '') {
        return items.slice();
    }

    return items.filter(item => normalizeSearchText(item.title).includes(query) === true);
};

/**
 * 並べ替えで使う値。取れない値は null で、並べ替えの向きに関係なく末尾に回す
 * @param item: DlnaItemView
 * @param key: DlnaSortKey
 * @return number | string | null
 */
const sortValueOf = (item: DlnaItemView, key: DlnaSortKey): number | string | null => {
    switch (key) {
        case 'date':
            return item.startAt;
        case 'size': {
            const index = getDefaultResourceIndex(item);
            const resource = item.resources.find(candidate => candidate.index === index);

            return resource?.sizeBytes ?? null;
        }
        case 'copy':
            return item.protection?.copyCount ?? null;
        case 'title':
            return item.title;
    }
};

/**
 * 並べ替え。フォルダは常に先頭にまとめ、同じ基準の中で並べる (安定ソート)
 * @param items: DlnaItemView[]
 * @param key: DlnaSortKey
 * @param order: DlnaSortOrder
 * @return DlnaItemView[]
 */
export const sortDlnaItems = (items: DlnaItemView[], key: DlnaSortKey, order: DlnaSortOrder): DlnaItemView[] => {
    const direction = order === 'asc' ? 1 : -1;

    return items.slice().sort((a, b) => {
        if (a.kind !== b.kind) {
            return a.kind === 'container' ? -1 : 1;
        }

        const valueA = sortValueOf(a, key);
        const valueB = sortValueOf(b, key);
        if (valueA === null || valueB === null) {
            if (valueA === valueB) {
                return 0;
            }

            return valueA === null ? 1 : -1;
        }
        if (typeof valueA === 'string' && typeof valueB === 'string') {
            return valueA.localeCompare(valueB, 'ja') * direction;
        }

        return ((valueA as number) - (valueB as number)) * direction;
    });
};

/** 選択の試行結果 */
export interface SelectItemResult {
    /** 更新後の選択 (拒否したときは変えない) */
    selected: DlnaItemView[];
    /** 拒否したときの理由。選べたら null */
    reason: string | null;
}

/**
 * 1 件を選択・解除する。選択済みなら外し、移動できない録画は理由を返して選ばない
 * @param selected: DlnaItemView[] 現在の選択
 * @param item: DlnaItemView 対象
 * @return SelectItemResult
 */
export const toggleSelectedItem = (selected: DlnaItemView[], item: DlnaItemView): SelectItemResult => {
    if (selected.some(candidate => candidate.objectId === item.objectId) === true) {
        return { selected: selected.filter(candidate => candidate.objectId !== item.objectId), reason: null };
    }

    const reason = getMoveBlockReason(item);
    if (reason !== null) {
        return { selected, reason };
    }

    return { selected: [...selected, item], reason: null };
};

/**
 * 表示中の行のうち移動できるものを全部選ぶ (既に選択済みのものは残す)。
 * フォルダと移動できない録画は対象外
 * @param selected: DlnaItemView[] 現在の選択
 * @param rows: DlnaItemView[] 表示中の行 (絞り込み後)
 * @return DlnaItemView[]
 */
export const selectAllMovable = (selected: DlnaItemView[], rows: DlnaItemView[]): DlnaItemView[] => {
    const next = selected.slice();
    for (const row of rows) {
        if (getMoveBlockReason(row) !== null) {
            continue;
        }
        if (next.some(candidate => candidate.objectId === row.objectId) === true) {
            continue;
        }
        next.push(row);
    }

    return next;
};

/**
 * 表示中の行のうち移動できる件数
 * @param rows: DlnaItemView[]
 * @return number
 */
export const countMovable = (rows: DlnaItemView[]): number => {
    return rows.filter(row => getMoveBlockReason(row) === null).length;
};
