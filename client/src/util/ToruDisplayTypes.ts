/**
 * 番組表でのトル数表示モード (ToruDisplayUtil.mjs の TORU_GUIDE_DISPLAY_MODES と一致させる)
 */
export type ToruGuideDisplayMode = 'standard' | 'popular' | 'popular-unreserved' | 'number' | 'hidden';

export const TORU_GUIDE_DISPLAY_MODE_ITEMS: { value: ToruGuideDisplayMode; title: string }[] = [
    { value: 'standard', title: '標準 (全番組にトル数)' },
    { value: 'popular', title: '人気番組のみ強調' },
    { value: 'popular-unreserved', title: '人気かつ未予約を強調' },
    { value: 'number', title: '数値のみ' },
    { value: 'hidden', title: '非表示' },
];
