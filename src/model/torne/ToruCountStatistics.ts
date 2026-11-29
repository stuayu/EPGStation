import { RegionalToruRecord, ToruBroadcastGroup, ToruPopularityLevel, ToruStatistics } from './ToruCountTypes';

/**
 * Derived from KonomiTV server/app/utils/TorneClient.py at 0a302598fd92169c5b43fa7a5eda53c145f8e16b.
 * Copyright (c) 2021-2026 tsukumi. Licensed under the MIT License.
 */
export default class ToruCountStatistics {
    /**
     * 地域ごとの放送グループ分布から平均・母標準偏差による基準値を算出する。
     * 統計に全レコードを使い、チャンネル照合より先に呼び出すこと。
     * @param records 地域別 API 応答
     * @return 地域 ID ごとの統計
     */
    public calculate(records: readonly RegionalToruRecord[]): Record<number, ToruStatistics> {
        const values = new Map<number, Map<number, number[]>>();
        for (const record of records) {
            let groups = values.get(record.regionId);
            if (groups === undefined) {
                groups = new Map();
                values.set(record.regionId, groups);
            }
            const counts = groups.get(record.group) ?? [];
            counts.push(record.count);
            groups.set(record.group, counts);
        }

        const result: Record<number, ToruStatistics> = {};
        for (const [regionId, groups] of values) {
            const highlightBases: Partial<Record<ToruBroadcastGroup, number>> = {};
            const countsByGroup: Partial<Record<ToruBroadcastGroup, number>> = {};
            for (const [group, counts] of groups) {
                countsByGroup[group as ToruBroadcastGroup] = counts.length;
                const max = Math.max(...counts);
                if (max < 2) continue;
                const mean = counts.reduce((sum, count) => sum + count, 0) / counts.length;
                const variance = counts.reduce((sum, count) => sum + (count - mean) ** 2, 0) / counts.length;
                const threshold = Math.floor(mean + 2 * Math.sqrt(variance));
                highlightBases[group as ToruBroadcastGroup] = Math.min(threshold, max - 1) + 1;
            }
            const bsBase = highlightBases[2];
            if (bsBase === undefined) delete highlightBases[5];
            else highlightBases[5] = bsBase;
            result[regionId] = { highlightBases, countsByGroup };
        }
        return result;
    }

    /** @param count トル数 @param base 人気度基準値 @return 倍率 */
    public ratio(count: number, base: number | null | undefined): number | null {
        return base == null || base <= 0 ? null : count / base;
    }

    /** @param ratio 基準値に対する倍率 @return 人気度段階 */
    public level(ratio: number | null): ToruPopularityLevel {
        if (ratio === null) return 'normal';
        if (ratio >= 12) return 'festival';
        if (ratio >= 6) return 'so-many';
        if (ratio >= 3) return 'many';
        return 'normal';
    }
}
