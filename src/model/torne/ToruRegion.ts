const range = (from: number, to: number): number[] => Array.from({ length: to - from + 1 }, (_v, i) => from + i);

/**
 * 地上波の広域局が使う地域番号 (ARIB TR-B14 の region_id 1〜6) と、含まれる都府県の地域番号。
 * トル数は都府県単位で届くので、広域局はこの都府県のどれかと照合する。
 */
const WIDE_AREAS: Readonly<Record<number, readonly number[]>> = {
    1: range(23, 29), // 関東
    2: range(40, 45), // 近畿
    3: [33, 38, 39], // 中京
    4: range(10, 16), // 北海道
    5: [47, 52], // 岡山・香川
    6: [48, 49], // 島根・鳥取
};

/** 地上波のサービス ID (上位 6 bit が地域番号) から、トル数を引く都府県の地域番号を返す */
export const toruRegionsOfService = (serviceId: number): readonly number[] => {
    const region = serviceId >>> 10;
    if (region >= 10 && region <= 62) return [region];

    return WIDE_AREAS[region] ?? [];
};
