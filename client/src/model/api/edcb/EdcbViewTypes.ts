import type * as apid from '../../../../../api';

/**
 * 予約の取り込み一覧 1 行の表示用モデル。
 * 放送局名の解決 (半角表示設定の読み込み) と状態・日時の整形を画面側で 1 回だけ行い、
 * 表のコンポーネントは表示するだけの形にする
 */
export interface EdcbReserveRow {
    item: apid.EdcbReservePlanItem;
    /** 放送局名。引けなければ null */
    channelName: string | null;
    /** 日付列 (例: 2026/12/09) */
    dateText: string;
    /** 曜文字 (例: 水) */
    dowText: string;
    /** 時間列 (例: 20:00) */
    timeText: string;
    /** 狭い画面で 1 行にまとめる用の開始日時 (例: 2026/12/09(水) 20:00) */
    startAtText: string;
    statusLabel: string;
    statusColor: string;
    statusHint: string;
    /** 選択できる行か (取り込み可) */
    importable: boolean;
}

/**
 * ドロップの対応づけ一覧 1 行の表示用モデル
 */
export interface EdcbDropRow {
    item: apid.EdcbDropPlanItem;
    dropsText: string;
    scramblesText: string;
}

/**
 * 予約画面の EDCB 予約概要 (表示のみ) の行に出すチップ。
 * duplicate = EPGStation でも予約済み、disabled = EDCB 側で無効
 */
export interface EdcbOverviewChip {
    label: string;
    color: string;
}

/**
 * 予約画面の EDCB 予約概要 (表示のみ) 1 行の表示用モデル。
 * 終了 (ended) の行は含まず、開始日時の昇順に並べる。
 * 局名の解決と日時・チップの整形は EdcbViewUtil.buildEdcbOverviewRows が 1 回だけ行い、
 * コンポーネントは表示するだけの形にする
 */
export interface EdcbOverviewRow {
    item: apid.EdcbReservePlanItem;
    /** 放送局名。引けなければ null */
    channelName: string | null;
    /** 日付列 (例: 2026/10/01) */
    dateText: string;
    /** 曜文字 (例: 木) */
    dowText: string;
    /** 時間列 (例: 14:00) */
    timeText: string;
    /** 狭い画面で 1 行にまとめる用の開始日時 (例: 2026/10/01(木) 14:00) */
    startAtText: string;
    /** 行に出すチップ。無ければ null */
    chip: EdcbOverviewChip | null;
}
