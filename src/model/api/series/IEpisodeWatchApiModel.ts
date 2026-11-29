import * as apid from '../../../../api';
import { WatchStatus } from '../../../db/entities/WatchHistory';

export default interface IEpisodeWatchApiModel {
    /**
     * シリーズの全話数の視聴状態を話数番号順に返す (視聴状態が無い話数は unwatched)
     * @param seriesId: number
     * @param userId: number | null 認証無効・匿名時は null (共有枠)
     * @return Promise<apid.SeriesEpisodeWatchResult | null> シリーズが無ければ null
     */
    getSeriesEpisodeWatch(seriesId: number, userId: number | null): Promise<apid.SeriesEpisodeWatchResult | null>;
    /**
     * 視聴状態を持つ話数を最後に更新された順で返す (話数単位の視聴履歴)
     * @param option: offset / limit / status (絞り込み)
     * @param userId: number | null
     * @return Promise<apid.EpisodeWatchRecords>
     */
    listEpisodeWatch(
        option: { offset: number; limit: number; status?: WatchStatus; isHalfWidth: boolean },
        userId: number | null,
    ): Promise<apid.EpisodeWatchRecords>;
    /**
     * 話数の視聴状態を手動で設定する (視聴済みにする / 未視聴に戻す)
     * @param episodeId: number
     * @param status: 'watched' | 'unwatched'
     * @param userId: number | null
     * @return Promise<apid.SeriesEpisodeWatch | null> 話数が無ければ null
     */
    setEpisodeWatch(
        episodeId: number,
        status: apid.PutEpisodeWatchOption['status'],
        userId: number | null,
    ): Promise<apid.SeriesEpisodeWatch | null>;
}
