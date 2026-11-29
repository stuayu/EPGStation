import * as apid from '../../../../api';
export default interface ISeriesEpisodesApiModel {
    /**
     * @param userId: 視聴状態の手動設定を引く利用者 (認証無効・匿名時は null)
     */
    list(
        seriesId: number,
        offset: number,
        limit: number,
        userId?: number | null,
    ): Promise<apid.SeriesEpisodesResult | null>;
}
