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
 * - conflict: 予約制御の重複 (追加の 409)
 * - notFound: 予約制御の找不到 (404)
 * - badRequest: 予約制御の入力不正 (400)
 * - other: 上記以外
 */
export type EdcbApiErrorKind = 'unconfigured' | 'invalidUrl' | 'requestFailed' | 'forbidden' | 'conflict' | 'notFound' | 'badRequest' | 'other';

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
 * EDCB 予約の制御 (追加・変更・削除) の失敗を画面の種別と文言へ直す。
 * 取り込み計画の describeEdcbApiError と違い、制御特有の 409 (重複) / 404 (找不到) / 400 (入力不正)
 * と、制御が未許可の 403 (EdcbControlNotAllowed) を日本語にする
 * @param err: unknown
 * @return EdcbApiErrorView
 */
export const describeEdcbControlError = (err: unknown): EdcbApiErrorView => {
    const status = readErrorStatus(err);
    const detail = readErrorMessage(err);
    const text = detail ?? '';

    if (text.includes('reserve revision changed') || text.includes('write not confirmed') || text.includes('change not confirmed')) {
        return { kind: 'conflict', message: 'EDCB予約の変更結果を確認できません。予約一覧を再取得してから編集してください。', detail };
    }
    if (status === 409 || text.includes('EdcbControlConflict')) {
        return { kind: 'conflict', message: 'この番組はすでに EDCB で予約されています。', detail };
    }
    if (status === 404 || text.includes('EdcbControlNotFound')) {
        return {
            kind: 'notFound',
            message: 'EDCB 側の予約または番組が見つかりません。EDCB の番組表と一致しない、または既に削除・変更されているかもしれません。',
            detail,
        };
    }
    if (status === 400 || text.includes('EdcbControlBadRequest')) {
        return { kind: 'badRequest', message: 'EDCB 予約の入力が不正です (優先度は 1〜5、マージンは -3600〜3600 秒)。', detail };
    }
    if (status === 403 || text.includes('EdcbControlNotAllowed')) {
        return { kind: 'forbidden', message: 'EDCB の予約の操作は許可されていません (config.yml の edcb.allowControl)。', detail };
    }
    if (status === 503 || text.includes('EdcbIsNotConfigured')) {
        return { kind: 'unconfigured', message: 'EDCB が未設定のため操作できませんでした (config.yml の edcb.ctrlUrl)。', detail };
    }
    if (status === 502 || text.includes('EdcbRequestFailed')) {
        return { kind: 'requestFailed', message: 'EDCB との通信に失敗しました。EDCB の起動と接続先 (edcb.ctrlUrl)、ネットワークを確認してください。', detail };
    }

    return { kind: 'other', message: 'EDCB 予約の操作に失敗しました。', detail };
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

// ---------------------------------------------------------------------------
// 予約画面の EDCB 予約の制御 (操作あり。edcb.allowControl)
// ---------------------------------------------------------------------------

/**
 * 予約画面に EDCB の予約の操作を出すか。
 * サーバの応答で allowControl === true (edcb.allowControl かつ edcb.ctrlUrl 非空) が
 * 確認できたときだけ真。取得に失敗して null / undefined になった場合は出さない (安全側)。
 * showReserves は関係しない (制御は表示専用とは別経路のため)
 * @param status: apid.EdcbStatus | null | undefined
 * @return boolean
 */
export const shouldShowEdcbControl = (status: apid.EdcbStatus | null | undefined): boolean => {
    if (status === null || status === undefined) return false;

    return status.allowControl === true;
};

/**
 * 制御用の予約が終了済みか (開始時刻ではなく終了時刻で判定する)
 * @param item: apid.EdcbControlReserveItem
 * @param now: number 判定の基準 unix ミリ秒
 * @return boolean
 */
export const isEdcbControlReserveEnded = (item: apid.EdcbControlReserveItem, now: number): boolean => item.endAt <= now;

/**
 * 制御用の行に出すチップの種類を返す。無効は「無効」、重複録画のモードは
 * 1 =「一部録画」、2 =「チューナー不足」。該当がなければ空配列
 * @param item: apid.EdcbControlReserveItem
 * @return EdcbOverviewChip[]
 */
export const describeEdcbControlChips = (item: apid.EdcbControlReserveItem): EdcbOverviewChip[] => {
    const chips: EdcbOverviewChip[] = [];
    if (item.enabled === false) chips.push({ label: '無効', color: 'default' });
    if (item.overlapMode === 1) chips.push({ label: '一部録画', color: 'warning' });
    if (item.overlapMode === 2) chips.push({ label: 'チューナー不足', color: 'error' });

    return chips;
};

/**
 * 予約画面の EDCB 予約の制御 (操作あり) 1 行の表示用モデル
 */
export interface EdcbControlOverviewRow {
    item: apid.EdcbControlReserveItem;
    /** 日付列 (例: 2026/10/01) */
    dateText: string;
    /** 曜文字 (例: 木) */
    dowText: string;
    /** 時間列 (例: 14:00) */
    timeText: string;
    /** 狭い画面で 1 行にまとめる用の開始日時 (例: 2026/10/01(木) 14:00) */
    startAtText: string;
    /** 行に出すチップ (無効 / 一部録画 / チューナー不足)。無ければ空配列 */
    chips: EdcbOverviewChip[];
    /** 無効な予約か (薄く表示する判定) */
    disabled: boolean;
}

/**
 * 予約画面の EDCB 予約の制御 (操作あり) に行を表示用モデルへ直す。
 * 終了済みを除き、開始日時の昇順に並べ、日時とチップを整形する。渡された配列は書き換えない
 * @param reserves: readonly apid.EdcbControlReserveItem[]
 * @param now: number 終了判定の基準 unix ミリ秒
 * @return EdcbControlOverviewRow[]
 */
export const buildEdcbControlOverviewRows = (reserves: readonly apid.EdcbControlReserveItem[], now: number): EdcbControlOverviewRow[] => {
    return reserves
        .filter(item => isEdcbControlReserveEnded(item, now) === false)
        .sort((a, b) => a.startAt - b.startAt)
        .map(item => ({
            item,
            dateText: formatEdcbDate(item.startAt),
            dowText: formatEdcbDayOfWeek(item.startAt),
            timeText: formatEdcbTime(item.startAt),
            startAtText: formatEdcbStartAt(item.startAt),
            chips: describeEdcbControlChips(item),
            disabled: item.enabled === false,
        }));
};

/**
 * 一覧から指定した番組 ID の予約を探す。番組 ID が無ければ null
 * @param reserves: readonly apid.EdcbControlReserveItem[]
 * @param programId: apid.ProgramId | null
 * @return apid.EdcbControlReserveItem | null
 */
export const findEdcbControlReserve = (
    reserves: readonly apid.EdcbControlReserveItem[],
    programId: apid.ProgramId | null,
): apid.EdcbControlReserveItem | null => {
    if (programId === null) return null;

    return reserves.find(item => item.programId === programId) ?? null;
};

/**
 * 設定ダイアログでの予約の編集状態。マージンは「EDCB の既定を使う」か開始・終了の秒で表す
 */
export interface EdcbControlReserveDraft {
    priority: number;
    tuijyuu: boolean;
    pittari: boolean;
    /** true ならマージンを既定設定に従う (開始・終了の値は無視) */
    useDefaultMargin: boolean;
    startMarginSec: number;
    endMarginSec: number;
    /** 詳細設定 (省略したものは変更しない) */
    recMode?: number;
    serviceDataMode?: apid.EdcbControlReserveItem['serviceDataMode'];
    continueRec?: boolean;
    partialRec?: boolean;
    tunerId?: number;
    suspendMode?: number;
    reboot?: boolean;
}

/** 録画モードの選択肢 */
export const EDCB_REC_MODE_ITEMS: readonly { title: string; value: number }[] = Object.freeze([
    { title: '全サービス', value: 0 },
    { title: '指定サービス', value: 1 },
    { title: '全サービス (デコードなし)', value: 2 },
    { title: '指定サービス (デコードなし)', value: 3 },
    { title: '視聴', value: 4 },
]);

/** 録画後の動作の選択肢 */
export const EDCB_SUSPEND_MODE_ITEMS: readonly { title: string; value: number }[] = Object.freeze([
    { title: '既定', value: 0 },
    { title: 'スタンバイ', value: 1 },
    { title: '休止', value: 2 },
    { title: 'シャットダウン', value: 3 },
    { title: '何もしない', value: 4 },
]);

/**
 * チューナー固定の選択肢 (「自動」と、EDCB が把握しているチューナー)。名前は末尾の .dll を除く
 * @param timeline: apid.EdcbTunerTimeline | null 取得できなければ null (自動だけにする)
 * @return { title: string; value: number }[]
 */
export const buildEdcbTunerChoices = (timeline: apid.EdcbTunerTimeline | null): { title: string; value: number }[] => [
    { title: '自動', value: 0 },
    ...(timeline?.tuners ?? []).map(tuner => ({ title: `${tuner.tunerId.toString(16).toUpperCase()} ${tuner.name.replace(/\.dll$/i, '')}`, value: tuner.tunerId })),
];

/**
 * 編集状態から PUT の変更差分を組み立てる。変更した項目だけを返し、何も変わっていなければ空オブジェクト。
 * マージンは開始・終了の両方指定か両方なし (サーバの検証に合わせる)。
 * 元が既定 (null) で編集も既定ならマージンは送らない
 * @param original: apid.EdcbControlReserveItem 編集中の予約
 * @param draft: EdcbControlReserveDraft
 * @return apid.EdcbControlReserveChgOption
 */
export const buildEdcbControlChgOption = (
    original: apid.EdcbControlReserveItem,
    draft: EdcbControlReserveDraft,
): apid.EdcbControlReserveChgOption => {
    const option: apid.EdcbControlReserveChgOption = {};

    if (draft.priority !== original.priority) option.priority = draft.priority;
    if (draft.tuijyuu !== original.tuijyuu) option.tuijyuu = draft.tuijyuu;
    if (draft.pittari !== original.pittari) option.pittari = draft.pittari;

    if (draft.useDefaultMargin === true) {
        // 既定を使う。元が既定でなければ既定へ戻す
        if (original.startMarginSec !== null || original.endMarginSec !== null) option.useDefaultMargin = true;
    } else {
        // 開始・終了の秒。片側だけ変わっても両方送る (サーバは両方指定か両方なしを要求)
        if (draft.startMarginSec !== original.startMarginSec || draft.endMarginSec !== original.endMarginSec) {
            option.startMarginSec = draft.startMarginSec;
            option.endMarginSec = draft.endMarginSec;
        }
    }

    // 詳細設定: 編集状態に値があり、元の値と違うものだけ (元の値が返っていない古いサーバーでは送らない)
    if (typeof draft.recMode === 'number' && typeof original.recMode === 'number' && draft.recMode !== original.recMode) option.recMode = draft.recMode;
    if (original.revision && draft.serviceDataMode !== undefined && original.serviceDataMode !== undefined &&
        draft.serviceDataMode !== original.serviceDataMode) option.serviceDataMode = draft.serviceDataMode;
    if (typeof draft.continueRec === 'boolean' && typeof original.continueRec === 'boolean' && draft.continueRec !== original.continueRec) option.continueRec = draft.continueRec;
    if (typeof draft.partialRec === 'boolean' && typeof original.partialRec === 'boolean' && draft.partialRec !== original.partialRec) option.partialRec = draft.partialRec;
    if (typeof draft.tunerId === 'number' && typeof original.tunerId === 'number' && draft.tunerId !== original.tunerId) option.tunerId = draft.tunerId;
    if (typeof draft.suspendMode === 'number' && typeof original.suspendMode === 'number' && draft.suspendMode !== original.suspendMode) option.suspendMode = draft.suspendMode;
    if (typeof draft.reboot === 'boolean' && typeof original.reboot === 'boolean' && draft.reboot !== original.reboot) option.reboot = draft.reboot;
    if (Object.keys(option).length > 0 && original.revision) option.expectedRevision = original.revision;

    return option;
};

// -----------------------------------------------------------------------------
// EDCB の動作状況 (録画中などの状態・通知・起動中のチューナー)
// -----------------------------------------------------------------------------

/** 動作状況の更新間隔 (ミリ秒)。サーバー側は通知を保持しているだけなので軽い */
export const EDCB_ACTIVITY_POLL_MS = 10 * 1000;

/** 動作状況の通知を最初に出す件数。超えた分は「すべて表示」で開く */
export const EDCB_ACTIVITY_EVENT_LIMIT = 10;

export interface EdcbServerStatusView {
    label: string;
    color: string;
    icon: string;
}

/**
 * EDCB の動作状態の表示 (ラベル・色・アイコン)
 * @param status: apid.EdcbActivity['serverStatus']
 * @return EdcbServerStatusView
 */
export const describeEdcbServerStatus = (status: apid.EdcbActivity['serverStatus']): EdcbServerStatusView => {
    switch (status) {
        case 'recording':
            return { label: '録画中', color: 'error', icon: 'mdi-record-rec' };
        case 'epgcap':
            return { label: 'EPG 取得中', color: 'info', icon: 'mdi-download' };
        case 'normal':
            return { label: '待機中', color: 'success', icon: 'mdi-check-circle-outline' };
        default:
            return { label: '状態不明', color: 'grey', icon: 'mdi-help-circle-outline' };
    }
};

/**
 * 通知の色 (失敗は error、追従などは warning)
 * @param level: apid.EdcbActivityEvent['level']
 * @return string
 */
export const describeEdcbEventColor = (level: apid.EdcbActivityEvent['level']): string => {
    switch (level) {
        case 'error':
            return 'error';
        case 'warn':
            return 'warning';
        default:
            return 'grey';
    }
};

/**
 * 通知の日時 (月/日 時:分:秒)
 * @param millis: number
 * @return string
 */
export const formatEdcbEventTime = (millis: number): string => {
    const date = new Date(millis);
    const pad = (value: number): string => value.toString().padStart(2, '0');

    return `${date.getMonth() + 1}/${date.getDate()} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
};

/**
 * 画面に出す通知を選ぶ。予約情報の更新など目立たないもの (minor) は showMinor のときだけ出す。
 * 失敗 (error) は minor でもサーバー側で minor にならないので必ず出る。新しい順のまま limit 件
 * @param events: readonly apid.EdcbActivityEvent[] 新しい順
 * @param showMinor: boolean
 * @param limit: number
 * @return apid.EdcbActivityEvent[]
 */
export const selectEdcbActivityEvents = (events: readonly apid.EdcbActivityEvent[], showMinor: boolean, limit: number): apid.EdcbActivityEvent[] =>
    events.filter(event => showMinor === true || event.minor === false).slice(0, limit);

/**
 * これまでに見た通知より新しい失敗の通知 (新しい順)。最初の取得では空 (lastCount が null)。
 * 画面を開いたあとに起きた失敗だけをスナックバーで知らせるために使う
 * @param events: readonly apid.EdcbActivityEvent[]
 * @param lastCount: number | null これまでに見た最大の巡回カウンタ。null は初回
 * @return apid.EdcbActivityEvent[]
 */
export const findNewEdcbErrorEvents = (events: readonly apid.EdcbActivityEvent[], lastCount: number | null): apid.EdcbActivityEvent[] => {
    if (lastCount === null) return [];

    return events.filter(event => event.level === 'error' && event.count > lastCount);
};

/**
 * 通知の最大の巡回カウンタ。通知が無ければ 0
 * @param events: readonly apid.EdcbActivityEvent[]
 * @return number
 */
export const maxEdcbEventCount = (events: readonly apid.EdcbActivityEvent[]): number => events.reduce((max, event) => Math.max(max, event.count), 0);

export interface EdcbTunerView {
    /** チューナー名 (BonDriver 名)。分からなければ「チューナー <id>」 */
    name: string;
    /** 録画中 / EPG 取得中 / 待機 */
    stateLabel: string;
    stateColor: string;
    /** 今録画している番組 (なければ null) */
    programText: string | null;
    /** ドロップ・スクランブル・信号レベル */
    qualityText: string;
    /** ドロップかスクランブルがあるか (注意の色にする) */
    hasQualityIssue: boolean;
}

/**
 * 起動中のチューナー 1 台の表示
 * @param tuner: apid.EdcbActivityTuner
 * @return EdcbTunerView
 */
export const describeEdcbTuner = (tuner: apid.EdcbActivityTuner): EdcbTunerView => {
    const name = tuner.tunerName !== null && tuner.tunerName !== '' ? tuner.tunerName.replace(/\.dll$/i, '') : `チューナー ${tuner.tunerId.toString(16).toUpperCase()}`;
    let stateLabel = '待機';
    let stateColor = 'grey';
    if (tuner.recording === true) {
        stateLabel = '録画中';
        stateColor = 'error';
    } else if (tuner.epgCap === true) {
        stateLabel = 'EPG 取得中';
        stateColor = 'info';
    }
    const programText = tuner.title === null ? null : tuner.stationName === null || tuner.stationName === '' ? tuner.title : `${tuner.title} (${tuner.stationName})`;

    return {
        name,
        stateLabel,
        stateColor,
        programText,
        qualityText: `ドロップ ${formatEdcbCount(tuner.drop)} / スクランブル ${formatEdcbCount(tuner.scramble)} / 信号 ${tuner.signalLevel.toFixed(1)}`,
        hasQualityIssue: tuner.drop > 0 || tuner.scramble > 0,
    };
};

/**
 * 動作状況の欄を出すか。制御が許可されているときだけ (EDCB の操作と同じ許可)
 * @param status: apid.EdcbStatus | null | undefined
 * @return boolean
 */
export const shouldShowEdcbActivity = (status: apid.EdcbStatus | null | undefined): boolean => shouldShowEdcbControl(status);

// -----------------------------------------------------------------------------
// EDCB の録画結果・自動予約
// -----------------------------------------------------------------------------

/** 録画結果 1 ページの件数 */
export const EDCB_RESULT_PAGE_SIZE = 20;

export type EdcbResultFilter = 'all' | 'problem' | 'error';

/** 録画結果の絞り込みの選択肢 (表示名つき) */
export const EDCB_RESULT_FILTERS: readonly { value: EdcbResultFilter; label: string }[] = Object.freeze([
    { value: 'all', label: 'すべて' },
    { value: 'problem', label: '注意と失敗' },
    { value: 'error', label: '失敗のみ' },
]);

/**
 * 録画結果の状態チップの色 (正常は success、注意は warning、失敗は error)
 * @param level: apid.EdcbRecResultItem['level']
 * @return string
 */
export const describeEdcbRecResultColor = (level: apid.EdcbRecResultItem['level']): string => {
    switch (level) {
        case 'error':
            return 'error';
        case 'warn':
            return 'warning';
        default:
            return 'success';
    }
};

/**
 * 録画の長さ (分)。1 時間以上は「1時間30分」
 * @param millis: number 開始から終了までのミリ秒
 * @return string
 */
export const formatEdcbDuration = (millis: number): string => {
    const minutes = Math.max(Math.round(millis / 60000), 0);
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    if (hours === 0) return `${minutes}分`;

    return rest === 0 ? `${hours}時間` : `${hours}時間${rest}分`;
};

/**
 * 録画結果 1 件の品質の一文 (ドロップ・スクランブル)。どちらも 0 なら「ドロップなし」
 * @param item: apid.EdcbRecResultItem
 * @return string
 */
export const describeEdcbRecResultQuality = (item: Pick<apid.EdcbRecResultItem, 'drops' | 'scrambles'>): string =>
    item.drops === 0 && item.scrambles === 0 ? 'ドロップなし' : `ドロップ ${formatEdcbCount(item.drops)} / スクランブル ${formatEdcbCount(item.scrambles)}`;

/**
 * 録画結果のページ数 (1 以上)
 * @param total: number
 * @return number
 */
export const resolveEdcbResultPages = (total: number): number => Math.max(Math.ceil(total / EDCB_RESULT_PAGE_SIZE), 1);

const DAYS_OF_WEEK = ['日', '月', '火', '水', '木', '金', '土'];

/**
 * 曜日 (0 = 日曜) の一覧を「月・金」に。空は「毎日」ではなく「指定なし」
 * @param days: readonly number[]
 * @return string
 */
export const formatEdcbDaysOfWeek = (days: readonly number[]): string => {
    if (days.length === 0) return '指定なし';
    if (days.length === 7) return '毎日';

    return days.map(day => DAYS_OF_WEEK[day] ?? '?').join('・');
};

/**
 * その日の 0 時からの秒を「HH:MM」に (24 時以上は 24:30 のまま)
 * @param sec: number
 * @return string
 */
export const formatEdcbSecOfDay = (sec: number): string => {
    const total = Math.max(Math.floor(sec / 60), 0);

    return `${Math.floor(total / 60).toString().padStart(2, '0')}:${(total % 60).toString().padStart(2, '0')}`;
};

export interface EdcbAutoAddView {
    /** 見出し (キーワード。無ければ「(キーワードなし)」) */
    title: string;
    /** 検索の方法 (正規表現・番組名のみ・大文字小文字を区別・あいまい) */
    methods: string[];
    /** 絞り込み条件 (局・ジャンル・日時) */
    conditions: string[];
    /** 状態 (無効・録画しない) のチップ */
    flags: string[];
}

/**
 * 自動予約 1 件の表示
 * @param item: apid.EdcbAutoAddItem
 * @return EdcbAutoAddView
 */
export const describeEdcbAutoAdd = (item: apid.EdcbAutoAddItem): EdcbAutoAddView => {
    const methods: string[] = [];
    if (item.regExp === true) methods.push('正規表現');
    if (item.titleOnly === true) methods.push('番組名のみ');
    if (item.caseSensitive === true) methods.push('大文字小文字を区別');
    if (item.aimai === true) methods.push('あいまい検索');

    const conditions: string[] = [];
    if (item.serviceCount > 0) conditions.push(`${formatEdcbCount(item.serviceCount)} 局`);
    if (item.contentCount > 0) conditions.push(`ジャンル ${formatEdcbCount(item.contentCount)} 件`);
    if (item.dateCount > 0) conditions.push(`日時 ${formatEdcbCount(item.dateCount)} 件`);

    const flags: string[] = [];
    if (item.disabled === true) flags.push('無効');
    if (item.recEnabled === false) flags.push('録画しない');

    return { title: item.keyword !== '' ? item.keyword : '(キーワードなし)', methods, conditions, flags };
};

/**
 * 曜日指定の自動予約 1 件の一行表示 (「月・金 07:00 (30分) 局名」)
 * @param item: apid.EdcbManualAddItem
 * @return string
 */
export const describeEdcbManualAdd = (item: apid.EdcbManualAddItem): string => {
    const station = item.stationName !== '' ? ` ${item.stationName}` : '';

    return `${formatEdcbDaysOfWeek(item.daysOfWeek)} ${formatEdcbSecOfDay(item.startSec)} (${formatEdcbDuration(item.durationSec * 1000)})${station}`;
};

/**
 * 結果・自動予約の欄を出すか。制御が許可されているときだけ
 * @param status: apid.EdcbStatus | null | undefined
 * @return boolean
 */
export const shouldShowEdcbInfoPanels = (status: apid.EdcbStatus | null | undefined): boolean => shouldShowEdcbControl(status);

// -----------------------------------------------------------------------------
// 直近 24 時間の録画結果の要約 (状況の欄に出す)
// -----------------------------------------------------------------------------

export interface EdcbRecentSummaryView {
    /** 一行の要約 (「直近 24 時間: 失敗 1 / 注意 2」。問題がなければ「直近 24 時間の録画に問題はありません」) */
    text: string;
    /** 失敗があれば error、注意だけなら warning、なければ success */
    color: string;
    /** 失敗か注意があるか */
    hasProblem: boolean;
}

/**
 * 直近 24 時間の録画結果の要約の表示。取得できていない (null) ときは出さない
 * @param recent: apid.EdcbActivityRecent | null | undefined
 * @return EdcbRecentSummaryView | null
 */
export const describeEdcbRecentSummary = (recent: apid.EdcbActivityRecent | null | undefined): EdcbRecentSummaryView | null => {
    if (recent === null || typeof recent === 'undefined') return null;
    if (recent.errorCount === 0 && recent.warnCount === 0) {
        return { text: '直近 24 時間の録画に問題はありません', color: 'success', hasProblem: false };
    }
    const parts: string[] = [];
    if (recent.errorCount > 0) parts.push(`失敗 ${formatEdcbCount(recent.errorCount)}`);
    if (recent.warnCount > 0) parts.push(`注意 ${formatEdcbCount(recent.warnCount)}`);

    return { text: `直近 24 時間: ${parts.join(' / ')}`, color: recent.errorCount > 0 ? 'error' : 'warning', hasProblem: true };
};

// -----------------------------------------------------------------------------
// 引き継ぎ・コピーの結果の説明 (二つの録画システムをまたぐ操作の結果を、利用者が次の行動を決められる文にする)
// -----------------------------------------------------------------------------

export interface EdcbOperationOutcomeView {
    /** 完了したか */
    success: boolean;
    /** 重大度 (success = 完了、warning = 完了せず元のまま、error = 同じ番組が両方に残るなど手動の対応が要る) */
    severity: 'success' | 'warning' | 'error';
    message: string;
}

/**
 * 予約の引き継ぎの結果の説明
 * @param result: apid.EdcbTakeoverResult
 * @param direction: apid.EdcbTakeoverOption['direction']
 * @return EdcbOperationOutcomeView
 */
export const describeEdcbTakeoverResult = (result: apid.EdcbTakeoverResult, direction: apid.EdcbTakeoverOption['direction']): EdcbOperationOutcomeView => {
    const to = direction === 'toEdcb' ? 'EDCB' : 'EPGStation';
    const from = direction === 'toEdcb' ? 'EPGStation' : 'EDCB';
    if (result.takenOver === true) {
        return { success: true, severity: 'success', message: `${to} へ引き継ぎました。${from} 側の予約は${direction === 'toEdcb' ? '取り消し' : '無効に'}しました` };
    }
    const reason = typeof result.reason === 'string' && result.reason !== '' ? `(${result.reason})` : '';
    switch (result.failure) {
        case 'ImportFailed':
        case 'AddFailed':
            return { success: false, severity: 'warning', message: `${to} へ引き継げませんでした。${from} 側の予約はそのままです ${reason}`.trim() };
        case 'RolledBack':
            return { success: false, severity: 'warning', message: `${from} 側の予約を片づけられなかったため、${to} に作った予約を削除して元に戻しました ${reason}`.trim() };
        case 'DuplicateRisk':
            return {
                success: false,
                severity: 'error',
                message: `同じ番組が EDCB と EPGStation の両方に残っています (二重録画になります)。どちらかの予約を手動で削除してください ${reason}`.trim(),
            };
        default:
            return { success: false, severity: 'warning', message: `引き継げませんでした ${reason}`.trim() };
    }
};

/**
 * ルールと EDCB の自動予約のコピーの結果の説明
 * @param result: apid.EdcbRuleCopyResult
 * @param direction: apid.EdcbRuleCopyDirection
 * @param disableSource: boolean コピー元を無効にする指定だったか
 * @return EdcbOperationOutcomeView
 */
export const describeEdcbRuleCopyResult = (result: apid.EdcbRuleCopyResult, direction: apid.EdcbRuleCopyDirection, disableSource: boolean): EdcbOperationOutcomeView => {
    const to = direction === 'ruleToEdcb' ? 'EDCB の自動予約' : 'EPGStation のルール';
    const from = direction === 'ruleToEdcb' ? 'EPGStation のルール' : 'EDCB の自動予約';
    if (result.copied === true) {
        return {
            success: true,
            severity: 'success',
            message:
                disableSource === true
                    ? `${to} としてコピーし、${from} は無効にしました`
                    : `${to} としてコピーしました。${from} も有効なままなので、同じ番組が両方で録画されます (二重録画)`,
        };
    }
    const reason = typeof result.reason === 'string' && result.reason !== '' ? `(${result.reason})` : '';
    switch (result.failure) {
        case 'CopyFailed':
            return { success: false, severity: 'warning', message: `コピーできませんでした。${from} はそのままです ${reason}`.trim() };
        case 'RolledBack':
            return { success: false, severity: 'warning', message: `${from} を無効にできなかったため、作った ${to} を削除して元に戻しました ${reason}`.trim() };
        case 'DuplicateRisk':
            return {
                success: false,
                severity: 'error',
                message: `同じ条件が ${from} と ${to} の両方で有効なまま残っています (二重録画になります)。どちらかを手動で無効にしてください ${reason}`.trim(),
            };
        default:
            return { success: false, severity: 'warning', message: `コピーできませんでした ${reason}`.trim() };
    }
};

/**
 * コピーの下見の要約 (「キーワード: ニュース / 除外: 再 / 局 2 / ジャンル 1 / 時間帯 1 / 優先度 3」)
 * @param preview: apid.EdcbRuleCopyPreview
 * @return string[]
 */
export const describeEdcbRuleCopyPreview = (preview: apid.EdcbRuleCopyPreview): string[] => {
    const lines: string[] = [`キーワード: ${preview.keyword !== '' ? preview.keyword : '(なし)'}`];
    if (preview.notKeyword !== '') lines.push(`除外キーワード: ${preview.notKeyword.length > 60 ? `${preview.notKeyword.slice(0, 60)}…` : preview.notKeyword}`);
    lines.push(`局: ${preview.serviceCount > 0 ? `${formatEdcbCount(preview.serviceCount)} 局` : '全局'}`);
    if (preview.genreCount > 0) lines.push(`ジャンル: ${formatEdcbCount(preview.genreCount)} 件`);
    if (preview.timeCount > 0) lines.push(`時間帯: ${formatEdcbCount(preview.timeCount)} 件`);
    lines.push(`優先度: ${preview.priority}`);
    lines.push(preview.enabled === true ? '状態: 有効' : '状態: 無効');

    return lines;
};

// -----------------------------------------------------------------------------
// EDCB と EPGStation の番組表の差
// -----------------------------------------------------------------------------

export interface EdcbEpgDiffSummary {
    /** 一行の要約 */
    text: string;
    /** 差があれば warning、なければ success */
    color: string;
    /** 差のある局の数 */
    mismatchChannels: number;
    /** 片方にしかない番組の総数 */
    mismatchEvents: number;
}

/**
 * 番組表の差の要約。差のある局を数え、差がなければ「差はありません」
 * @param diff: apid.EdcbEpgDiff
 * @return EdcbEpgDiffSummary
 */
export const summarizeEdcbEpgDiff = (diff: apid.EdcbEpgDiff): EdcbEpgDiffSummary => {
    const mismatched = diff.services.filter(service => service.onlyEdcbCount > 0 || service.onlyEpgstationCount > 0);
    const mismatchEvents = mismatched.reduce((sum, service) => sum + service.onlyEdcbCount + service.onlyEpgstationCount, 0);
    const skipped = diff.skippedChannels > 0 ? ` (EDCB に対応する局がなく ${formatEdcbCount(diff.skippedChannels)} 局は比べていません)` : '';
    if (mismatched.length === 0) {
        return {
            text: `${formatEdcbCount(diff.checkedChannels)} 局を比べ、今後 ${diff.hours} 時間の番組表に差はありません${skipped}`,
            color: 'success',
            mismatchChannels: 0,
            mismatchEvents: 0,
        };
    }

    return {
        text: `${formatEdcbCount(diff.checkedChannels)} 局のうち ${formatEdcbCount(mismatched.length)} 局に差があります (片方にしかない番組 ${formatEdcbCount(mismatchEvents)} 件)${skipped}`,
        color: 'warning',
        mismatchChannels: mismatched.length,
        mismatchEvents,
    };
};

/**
 * 差のある局だけを、差の多い順に並べる
 * @param diff: apid.EdcbEpgDiff
 * @return apid.EdcbEpgDiffService[]
 */
export const pickEdcbEpgDiffMismatches = (diff: apid.EdcbEpgDiff): apid.EdcbEpgDiffService[] =>
    diff.services
        .filter(service => service.onlyEdcbCount > 0 || service.onlyEpgstationCount > 0)
        .sort((a, b) => b.onlyEdcbCount + b.onlyEpgstationCount - (a.onlyEdcbCount + a.onlyEpgstationCount) || a.channelId - b.channelId);

/** 番組表の差を比べる時間の選択肢 (時間) */
export const EDCB_EPG_DIFF_HOURS = Object.freeze([3, 6, 12]);

// -----------------------------------------------------------------------------
// ルール一覧に出す EDCB の自動予約 (編集フォームと反映)
// -----------------------------------------------------------------------------

/** 自動予約の編集フォームの値 */
export interface EdcbAutoAddForm {
    enabled: boolean;
    priority: number;
    keyword: string;
    notKeyword: string;
    note: string;
    regExp: boolean;
    titleOnly: boolean;
    caseSensitive: boolean;
    aimai: boolean;
    channelIds: number[];
    genres: { genre: number; subGenre?: number }[];
}

const sameNumberSet = (a: readonly number[], b: readonly number[]): boolean => a.length === b.length && [...a].sort().join(',') === [...b].sort().join(',');

const sameGenres = (a: readonly { genre: number; subGenre?: number }[], b: readonly { genre: number; subGenre?: number }[]): boolean => {
    const key = (genre: { genre: number; subGenre?: number }): string => `${genre.genre}:${typeof genre.subGenre === 'number' ? genre.subGenre : '*'}`;

    return a.length === b.length && a.map(key).sort().join(',') === b.map(key).sort().join(',');
};

/**
 * 自動予約の編集フォームの初期値 (いまの自動予約の値)
 * @param item: apid.EdcbAutoAddItem
 * @return EdcbAutoAddForm
 */
export const buildEdcbAutoAddForm = (item: apid.EdcbAutoAddItem): EdcbAutoAddForm => ({
    enabled: item.disabled === false,
    priority: item.priority,
    keyword: item.keyword,
    notKeyword: item.notKeyword,
    note: item.note ?? '',
    regExp: item.regExp,
    titleOnly: item.titleOnly,
    caseSensitive: item.caseSensitive,
    aimai: item.aimai,
    channelIds: [...item.channelIds],
    genres: item.genres.map(genre => ({ ...genre })),
});

/**
 * 編集フォームから、変更した項目だけの更新内容を作る (変更がなければ null)。
 * EPGStation に無い局が条件に含まれているとき、局の条件を変えなければ局は送らない (それらを外してしまわないため)
 * @param item: apid.EdcbAutoAddItem
 * @param form: EdcbAutoAddForm
 * @return apid.EdcbAutoAddChgOption | null
 */
export const buildEdcbAutoAddChgOption = (item: apid.EdcbAutoAddItem, form: EdcbAutoAddForm): apid.EdcbAutoAddChgOption | null => {
    const option: apid.EdcbAutoAddChgOption = {};
    if (form.enabled !== (item.disabled === false)) option.enabled = form.enabled;
    if (form.priority !== item.priority) option.priority = form.priority;
    if (form.keyword !== item.keyword) option.keyword = form.keyword;
    if (form.notKeyword !== item.notKeyword) option.notKeyword = form.notKeyword;
    if (form.note !== (item.note ?? '')) option.note = form.note;
    if (form.regExp !== item.regExp) option.regExp = form.regExp;
    if (form.titleOnly !== item.titleOnly) option.titleOnly = form.titleOnly;
    if (form.caseSensitive !== item.caseSensitive) option.caseSensitive = form.caseSensitive;
    if (form.aimai !== item.aimai) option.aimai = form.aimai;
    if (sameNumberSet(form.channelIds, item.channelIds) === false) option.channelIds = [...form.channelIds];
    if (sameGenres(form.genres, item.genres) === false) option.genres = form.genres.map(genre => ({ ...genre }));

    return Object.keys(option).length === 0 ? null : option;
};

/**
 * 編集フォームの入力の問題 (空なら保存できる)。EDCB は検索キーワードもジャンルも局もない自動予約を作れない
 * @param form: EdcbAutoAddForm
 * @return string[]
 */
export const validateEdcbAutoAddForm = (form: EdcbAutoAddForm): string[] => {
    const problems: string[] = [];
    if (form.keyword.trim() === '' && form.genres.length === 0 && form.channelIds.length === 0) {
        problems.push('検索キーワード・ジャンル・放送局のいずれかを指定してください');
    }
    if (form.keyword.length > 1000) problems.push('検索キーワードは 1000 文字以内にしてください');
    if (form.note.length > 1000) problems.push('メモは 1000 文字以内にしてください');
    if (form.notKeyword.length > 4000) problems.push('除外キーワードは 4000 文字以内にしてください');

    return problems;
};

const DAY_NAMES = ['日', '月', '火', '水', '木', '金', '土'];

/**
 * 時間帯の条件 (ルールの SearchTime と同じ形) を読める文にする (「月・火 18:00〜06:00」)。24 時間以上の長さや曜日なしは省く
 * @param times: readonly apid.SearchTime[]
 * @return string[]
 */
export const describeEdcbAutoAddTimes = (times: readonly apid.SearchTime[]): string[] =>
    times.map(time => {
        const startMinutes = (time.start ?? 0) * 60 + (time.startMinute ?? 0);
        const rangeMinutes = typeof time.rangeMinute === 'number' ? time.rangeMinute : (time.range ?? 0) * 60;
        const end = (startMinutes + rangeMinutes) % (24 * 60);
        const hhmm = (minutes: number): string => `${Math.floor(minutes / 60).toString().padStart(2, '0')}:${(minutes % 60).toString().padStart(2, '0')}`;
        const days = DAY_NAMES.filter((_, index) => (time.week & (1 << index)) !== 0);

        return `${days.length === 7 ? '毎日' : days.join('・')} ${hhmm(startMinutes)}〜${hhmm(end)}`;
    });

// -----------------------------------------------------------------------------
// 自動予約の条件で選ばれる番組
// -----------------------------------------------------------------------------

/**
 * 選ばれる番組 1 件の一行表示 (「12/12(土) 23:00 〜 23:30 局名」。番組名は別に出す)
 * @param item: apid.EdcbAutoAddMatchItem
 * @return string
 */
export const formatEdcbMatchTime = (item: apid.EdcbAutoAddMatchItem): string =>
    `${formatEdcbDate(item.startAt).slice(5)}(${formatEdcbDayOfWeek(item.startAt)}) ${formatEdcbTime(item.startAt)} 〜 ${formatEdcbTime(item.endAt)}${item.stationName !== '' ? ` ${item.stationName}` : ''}`;

/**
 * 選ばれる番組の要約 (「該当 12 件」。多いときは「先頭 50 件を表示 (該当 80 件)」)
 * @param matches: apid.EdcbAutoAddMatches
 * @return string
 */
export const describeEdcbMatchesSummary = (matches: apid.EdcbAutoAddMatches): string => {
    if (matches.total === 0) return 'これから放送される該当番組はありません';

    return matches.total > matches.items.length ? `先頭 ${matches.items.length} 件を表示 (該当 ${formatEdcbCount(matches.total)} 件)` : `該当 ${formatEdcbCount(matches.total)} 件`;
};
