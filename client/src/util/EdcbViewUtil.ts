import type * as apid from '../../../api';
import type { EdcbOverviewChip, EdcbOverviewRow } from '../model/api/edcb/EdcbViewTypes';

/**
 * EDCB 連携画面 (予約の取り込み・ドロップ情報の同期) の表示を決める純粋関数。
 * 画面とテストの両方がここを通るため、状態の文言・色、エラーの振り分け、
 * ページ分割、結果の集計を 1 か所に揃える。
 */

/** 一覧 1 ページの件数。数百〜数千件でも 1 回の描画を軽くする */
export const EDCB_PAGE_SIZE = 50;

/** 予約画面の EDCB 予約概要 (表示のみ) で最初に出す件数。超えた分は「すべて表示」で開く */
export const EDCB_OVERVIEW_LIMIT = 20;

/** 設定 > サーバー設定 の「設定ファイル」タブで edcb.url だけを絞り込んで開く導線 */
export const EDCB_SETTINGS_LINK_TO = Object.freeze({
    path: '/settings/system',
    query: Object.freeze({ tab: 'config', keyword: 'edcb' }),
});

/** 予約の取り込み状態の表示 (ラベル・色・説明) */
export interface EdcbReserveStatusView {
    label: string;
    color: string;
    hint: string;
}

const RESERVE_STATUS_VIEWS: Record<apid.EdcbReservePlanStatus, EdcbReserveStatusView> = {
    importable: {
        label: '取り込み可',
        color: 'success',
        hint: '手動予約として取り込めます',
    },
    duplicate: {
        label: '重複',
        color: 'warning',
        hint: '同じ局の既存予約と重なっています',
    },
    unknownChannel: {
        label: '局が不明',
        color: 'error',
        hint: 'EPGStation に放送局が見つかりません',
    },
    ended: {
        label: '終了',
        color: 'default',
        hint: '終了済みの予約です',
    },
    disabled: {
        label: '無効',
        color: 'default',
        hint: '無効または視聴予約の予約です',
    },
};

/**
 * 予約の取り込み状態の表示を返す。未知の値でも画面が壊れないようラベルへそのまま出す
 * @param status: apid.EdcbReservePlanStatus
 * @return EdcbReserveStatusView
 */
export const describeEdcbReserveStatus = (status: apid.EdcbReservePlanStatus): EdcbReserveStatusView => {
    const view = RESERVE_STATUS_VIEWS[status];
    if (typeof view === 'undefined') {
        return { label: String(status), color: 'default', hint: '' };
    }

    return view;
};

/**
 * 取り込める状態か (この状態の行だけが選択できる)
 * @param status: apid.EdcbReservePlanStatus
 * @return boolean
 */
export const isEdcbReserveImportable = (status: apid.EdcbReservePlanStatus): boolean => status === 'importable';

/**
 * 選択できる行 (取り込み可) の EDCB 側予約 ID を、一覧の順序のまま返す
 * @param items: apid.EdcbReservePlanItem[]
 * @return number[]
 */
export const collectImportableReserveIds = (items: readonly apid.EdcbReservePlanItem[]): number[] => {
    const ids: number[] = [];
    for (const item of items) {
        if (isEdcbReserveImportable(item.status) === true) ids.push(item.reserveId);
    }

    return ids;
};

// ---------------------------------------------------------------------------
// エラーの振り分け
// ---------------------------------------------------------------------------

/**
 * EDCB API の失敗の種類。
 * - unconfigured: config.yml の edcb.url が未設定 (503)
 * - invalidUrl: edcb.url が http / https 以外 (503)
 * - requestFailed: EDCB との通信・応答パースに失敗 (502)
 * - forbidden: 管理者ではない (403)
 * - other: 上記以外
 */
export type EdcbApiErrorKind = 'unconfigured' | 'invalidUrl' | 'requestFailed' | 'forbidden' | 'other';

export interface EdcbApiErrorView {
    kind: EdcbApiErrorKind;
    /** 画面に出す日本語の要約 */
    message: string;
    /** サーバが返した原文 (無ければ null)。詳細の開閉に使う */
    detail: string | null;
}

/**
 * axios の例外から HTTP ステータスを取り出す
 * @param err: unknown
 * @return number | null
 */
const readErrorStatus = (err: unknown): number | null => {
    const status = (err as { response?: { status?: unknown } } | null)?.response?.status;

    return typeof status === 'number' ? status : null;
};

/**
 * axios の例外からサーバのメッセージを取り出す。
 * EDCB の失敗は `{ code, message }` で返るため message を、それ以外 は例外の文字列を使う
 * @param err: unknown
 * @return string | null
 */
const readErrorMessage = (err: unknown): string | null => {
    const data = (err as { response?: { data?: unknown } } | null)?.response?.data;
    if (data !== null && typeof data === 'object') {
        const message = (data as { message?: unknown }).message;
        if (typeof message === 'string' && message !== '') return message;
    }
    if (err instanceof Error && err.message !== '') return err.message;

    return null;
};

/**
 * EDCB API の失敗を画面の種別と文言へ直す。
 * 未設定 (503) は config.yml の edcb.url を設定する案内へ、通信失敗 (502) は再試行の案内へ分ける
 * @param err: unknown
 * @return EdcbApiErrorView
 */
export const describeEdcbApiError = (err: unknown): EdcbApiErrorView => {
    const status = readErrorStatus(err);
    const detail = readErrorMessage(err);
    const text = detail ?? '';

    if (status === 403) {
        return { kind: 'forbidden', message: 'EDCB 連携はシステム管理者だけが利用できます。', detail };
    }
    // URL 不正も 503 で返るため、未設定より先に消息で切り分ける
    if (text.includes('EdcbUrlIsInvalid')) {
        return {
            kind: 'invalidUrl',
            message: 'EDCB の URL が不正です (config.yml の edcb.url は http / https で指定してください)。',
            detail,
        };
    }
    if (status === 503 || text.includes('EdcbIsNotConfigured')) {
        return {
            kind: 'unconfigured',
            message: 'EDCB が未設定のため取得できませんでした (config.yml の edcb.url)。',
            detail,
        };
    }
    if (status === 502 || text.includes('EdcbRequestFailed') || text.includes('EdcbRecInfoPaginationIncomplete')) {
        return {
            kind: 'requestFailed',
            message: 'EDCB との通信に失敗しました。EDCB の起動と URL、ネットワークを確認してください。',
            detail,
        };
    }

    return { kind: 'other', message: 'EDCB 連携の操作に失敗しました。', detail };
};

/**
 * 未設定 (または URL 不正) のときに出す案内。管理者だけが設定画面へ飛べる導線を持つ
 * @param canOpenSettings: boolean 利用者がサーバー設定を開けるか
 * @return { title: string; steps: readonly string[]; linkText: string | null; linkTo: object | null }
 */
export const describeEdcbSetupGuide = (canOpenSettings: boolean): {
    title: string;
    steps: readonly string[];
    linkText: string | null;
    linkTo: { path: string; query: { tab: string; keyword: string } } | null;
} => {
    return {
        title: 'EDCB 連携が未設定です',
        steps: [
            'config.yml の edcb.url に EDCB の WebAPI の URL を書きます (例: http://192.168.0.10:5510)。',
            'http / https 以外や空の値は拒否されます。末尾のスラッシュはあってもかまいません。',
            '変更は再起動なしで反映されます。保存してからこの画面の「EDCB から読み込む」を押し直してください。',
        ],
        linkText: canOpenSettings === true ? 'サーバー設定を開く' : null,
        linkTo: canOpenSettings === true ? EDCB_SETTINGS_LINK_TO : null,
    };
};

// ---------------------------------------------------------------------------
// 結果の集計
// ---------------------------------------------------------------------------

/** 取り込み結果 1 件の失敗表示 */
export interface EdcbImportFailure {
    reserveId: number;
    reason: string;
}

export interface EdcbImportSummary {
    total: number;
    succeeded: number;
    failed: number;
    failures: EdcbImportFailure[];
}

/**
 * 予約の取り込み結果を成功・失敗と失敗理由へ集計する。
 * 1 件の失敗で残りを止めない API のため、失敗した行だけ並べる
 * @param results: apid.EdcbReserveImportResultItem[]
 * @return EdcbImportSummary
 */
export const summarizeEdcbImportResults = (results: readonly apid.EdcbReserveImportResultItem[]): EdcbImportSummary => {
    const failures: EdcbImportFailure[] = [];
    let succeeded = 0;
    for (const result of results) {
        if (result.imported === true) {
            succeeded += 1;
            continue;
        }
        failures.push({ reserveId: result.reserveId, reason: result.reason ?? '理由が返されませんでした' });
    }

    return { total: results.length, succeeded, failed: failures.length, failures };
};

export interface EdcbDropSyncFailure {
    recordedId: number;
    reason: string;
}

export interface EdcbDropSyncSummary {
    total: number;
    succeeded: number;
    notSaved: number;
    failures: EdcbDropSyncFailure[];
}

/**
 * ドロップ情報の同期結果を保存できた件数と未保存の理由へ集計する。
 * dropLogFileId が既にある録画のスキップも失敗も synced=false で返るため、
 * 区別はサーバの理由文に任せて 1 列表記にする
 * @param results: apid.EdcbDropSyncResultItem[]
 * @return EdcbDropSyncSummary
 */
export const summarizeEdcbDropSyncResults = (results: readonly apid.EdcbDropSyncResultItem[]): EdcbDropSyncSummary => {
    const failures: EdcbDropSyncFailure[] = [];
    let succeeded = 0;
    for (const result of results) {
        if (result.synced === true) {
            succeeded += 1;
            continue;
        }
        failures.push({ recordedId: result.recordedId, reason: result.reason ?? '理由が返されませんでした' });
    }

    return { total: results.length, succeeded, notSaved: failures.length, failures };
};

// ---------------------------------------------------------------------------
// ページ分割
// ---------------------------------------------------------------------------

/**
 * 総件数から総ページ数へ直す (0 件でも 1 ページあるものとして扱う)
 * @param total: number
 * @param pageSize: number
 * @return number
 */
export const resolveEdcbTotalPages = (total: number, pageSize: number): number => {
    if (total <= 0) return 1;

    return Math.ceil(total / pageSize);
};

/**
 * ページ番号を一覧の長さに収める (件数が減ったあとの古いページ番号対策)
 * @param page: number 1 始まり
 * @param totalPages: number
 * @return number
 */
export const resolveEdcbPage = (page: number, totalPages: number): number => {
    if (totalPages <= 1) return 1;
    if (!Number.isFinite(page)) return 1;

    return Math.min(Math.max(1, Math.floor(page)), totalPages);
};

/**
 * 一覧から 1 ページ分を切り出す。渡された配列は書き換えない
 * @param items: readonly T[]
 * @param page: number 1 始まり
 * @param pageSize: number
 * @return T[]
 */
export const paginateEdcbItems = <T>(items: readonly T[], page: number, pageSize: number): T[] => {
    const size = pageSize > 0 ? Math.floor(pageSize) : EDCB_PAGE_SIZE;
    const start = (resolveEdcbPage(page, resolveEdcbTotalPages(items.length, size)) - 1) * size;

    return items.slice(start, start + size);
};

// ---------------------------------------------------------------------------
// 日時表示
// ---------------------------------------------------------------------------

const DOW_LABELS: readonly string[] = ['日', '月', '火', '水', '木', '金', '土'];

/**
 * 一覧に出す日付 (年の要る形)
 * @param millis: number unix ミリ秒
 * @return string 例: 2026/12/09
 */
export const formatEdcbDate = (millis: number): string => {
    const date = new Date(millis);
    const pad = (value: number): string => String(value).padStart(2, '0');

    return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())}`;
};

/**
 * 一覧に出す曜文字
 * @param millis: number unix ミリ秒
 * @return string 例: 水
 */
export const formatEdcbDayOfWeek = (millis: number): string => DOW_LABELS[new Date(millis).getDay()] ?? '';

/**
 * 一覧に出す時刻
 * @param millis: number unix ミリ秒
 * @return string 例: 20:00
 */
export const formatEdcbTime = (millis: number): string => {
    const date = new Date(millis);
    const pad = (value: number): string => String(value).padStart(2, '0');

    return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

/**
 * 狭い画面で 1 行にまとめる開始日時
 * @param millis: number unix ミリ秒
 * @return string 例: 2026/12/09(水) 20:00
 */
export const formatEdcbStartAt = (millis: number): string => `${formatEdcbDate(millis)}(${formatEdcbDayOfWeek(millis)}) ${formatEdcbTime(millis)}`;

/**
 * 件数を 3 桁区切りで整形する
 * @param value: number
 * @return string
 */
export const formatEdcbCount = (value: number): string => value.toLocaleString('ja-JP');

// ---------------------------------------------------------------------------
// 予約画面の EDCB 予約概要 (表示のみ)
// ---------------------------------------------------------------------------

/**
 * 予約画面に EDCB の予約概要を出するか。
 * サーバの応答で configured && showReserves が確認できたときだけ真。
 * 取得に失敗して null / undefined になった場合は出さない (安全側)
 * @param status: apid.EdcbStatus | null | undefined
 * @return boolean
 */
export const shouldShowEdcbReserves = (status: apid.EdcbStatus | null | undefined): boolean => {
    if (status === null || status === undefined) return false;

    return status.configured === true && status.showReserves === true;
};

/**
 * 概要の行に出すチップの種類を返す。
 * duplicate は「EPGStation でも予約済み」、disabled は「EDCB 側で無効」。それ以外は null
 * @param status: apid.EdcbReservePlanStatus
 * @return EdcbOverviewChip | null
 */
export const describeEdcbOverviewChip = (status: apid.EdcbReservePlanStatus): EdcbOverviewChip | null => {
    if (status === 'duplicate') return { label: 'EPGStation でも予約済み', color: 'warning' };
    if (status === 'disabled') return { label: 'EDCB 側で無効', color: 'default' };

    return null;
};

/**
 * 予約画面の概要に行を表示用モデルへ直す。
 * 終了 (ended) の行を除き、開始日時の昇順に並べ、局名と日時・チップを整形する。
 * 渡された配列は書き換えない
 * @param reserves: readonly apid.EdcbReservePlanItem[]
 * @param resolveChannelName: (item: apid.EdcbReservePlanItem) => string | null 局名を引く関数 (省略時は null)
 * @return EdcbOverviewRow[]
 */
export const buildEdcbOverviewRows = (
    reserves: readonly apid.EdcbReservePlanItem[],
    resolveChannelName: (item: apid.EdcbReservePlanItem) => string | null = () => null,
): EdcbOverviewRow[] => {
    return reserves
        .filter(item => item.status !== 'ended')
        .sort((a, b) => a.startAt - b.startAt)
        .map(item => ({
            item,
            channelName: resolveChannelName(item),
            dateText: formatEdcbDate(item.startAt),
            dowText: formatEdcbDayOfWeek(item.startAt),
            timeText: formatEdcbTime(item.startAt),
            startAtText: formatEdcbStartAt(item.startAt),
            chip: describeEdcbOverviewChip(item.status),
        }));
};
