/**
 * 番組表でのトル数表示モード (ToruDisplayUtil.mjs の TORU_GUIDE_DISPLAY_MODES と一致させる)
 */
export type ToruGuideDisplayMode = 'standard' | 'popular' | 'popular-unreserved' | 'number' | 'hidden';

/** トル数の地域別・全国表示。ブラウザ単位の設定。 */
export type ToruCountDisplayMode = 'national' | 'local';

/** 同じタブ内でトル数の表示設定が保存されたことを知らせるイベント。 */
export const TORU_DISPLAY_SETTING_CHANGE_EVENT = 'epgstation:toru-display-setting-change';

export const TORU_GUIDE_DISPLAY_MODE_ITEMS: { value: ToruGuideDisplayMode; title: string }[] = [
    { value: 'standard', title: '標準 (全番組にトル数)' },
    { value: 'popular', title: '人気番組のみ強調' },
    { value: 'popular-unreserved', title: '人気かつ未予約を強調' },
    { value: 'number', title: '数値のみ' },
    { value: 'hidden', title: '非表示' },
];
