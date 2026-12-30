/**
 * 同じ番組を複数の局が放送しているときに、代表にする局を決める順序。
 * 地上波は放送地域の大きい順 (関東広域のキー局が先頭)、続いて BS、CS の順に並べる。
 */

/** 並べ替えに使う局の情報 (DB の Channel と API の放送局のどちらも渡せる) */
export interface StationScaleTarget {
    serviceId: number;
    networkId: number;
    remoteControlKeyId?: number | null;
}

/**
 * 地域番号 (ARIB TR-B14 の region_id) を大規模な順に並べたもの。
 * 関東広域・東京・近畿広域・大阪・中京広域・愛知・北海道広域・札幌・福岡・宮城・広島
 */
const MAJOR_REGIONS: readonly number[] = [1, 23, 2, 40, 3, 33, 4, 10, 55, 17, 46];

const isTerrestrial = (networkId: number): boolean => networkId >= 0x7880 && networkId <= 0x7fef;

const scaleKey = (station: StationScaleTarget): number[] => {
    if (isTerrestrial(station.networkId)) {
        const region = station.serviceId >>> 10;
        const major = MAJOR_REGIONS.indexOf(region);

        return [0, major === -1 ? MAJOR_REGIONS.length + region : major, station.remoteControlKeyId ?? 99];
    }

    // BS の network_id は 4。それ以外の衛星 (CS / SKY / 4K) は後ろにする
    return [station.networkId === 4 ? 1 : 2, station.networkId, 0];
};

/** 大規模な局ほど前に来る比較関数。局の情報が引けないものは末尾にする */
export const compareStationScale = (
    a: StationScaleTarget | null | undefined,
    b: StationScaleTarget | null | undefined,
): number => {
    if (!a || !b) return Number(!a) - Number(!b);
    const keyA = scaleKey(a);
    const keyB = scaleKey(b);
    for (let i = 0; i < keyA.length; i++) {
        if (keyA[i] !== keyB[i]) return keyA[i] - keyB[i];
    }

    return a.serviceId - b.serviceId;
};
