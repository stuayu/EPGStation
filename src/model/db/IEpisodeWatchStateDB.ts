import EpisodeWatchState, { EpisodeManualWatchStatus } from '../../db/entities/EpisodeWatchState';
import SeriesEpisode from '../../db/entities/SeriesEpisode';
import { WatchStatus } from '../../db/entities/WatchHistory';

/**
 * 話数に紐付く録画ファイルの視聴履歴 1 件 (RecordedSeriesLink と WatchHistory を結合した行)
 */
export interface EpisodeHistoryRow {
    episodeId: number;
    seriesId: number;
    recordedId: number;
    videoFileId: number;
    status: WatchStatus;
    position: number;
    duration: number;
    updatedAt: number;
}

export interface UpsertEpisodeWatchStateOption {
    episodeId: number;
    // 認証無効・匿名時は null (共有枠)
    userId: number | null;
    status: EpisodeManualWatchStatus;
    now: number;
}

export default interface IEpisodeWatchStateDB {
    /**
     * シリーズに属する話数を取得する
     * @param seriesId: number
     * @return Promise<SeriesEpisode[]>
     */
    findEpisodesBySeriesId(seriesId: number): Promise<SeriesEpisode[]>;
    /**
     * 話数 id で話数を取得する (500 件ずつ分割して IN 句を組む)
     * @param ids: number[]
     * @return Promise<SeriesEpisode[]>
     */
    findEpisodesByIds(ids: number[]): Promise<SeriesEpisode[]>;
    /**
     * 話数に紐付いた録画ファイルの視聴履歴を取得する。seriesId を指定するとそのシリーズだけ
     * @param seriesId: number | null
     * @return Promise<EpisodeHistoryRow[]>
     */
    findHistoryRows(seriesId: number | null): Promise<EpisodeHistoryRow[]>;
    /**
     * 手動設定の行を取得する。episodeIds が null なら利用者の全件
     * @param userId: number | null
     * @param episodeIds: number[] | null
     * @return Promise<EpisodeWatchState[]>
     */
    findManualStates(userId: number | null, episodeIds: number[] | null): Promise<EpisodeWatchState[]>;
    /**
     * 話数の手動設定を書き込む (同じ話数・利用者の行があれば更新する)
     * @param o: UpsertEpisodeWatchStateOption
     * @return Promise<EpisodeWatchState>
     */
    upsertManual(o: UpsertEpisodeWatchStateOption): Promise<EpisodeWatchState>;
    /**
     * シリーズ id から表示名を取得する
     * @param ids: number[]
     * @return Promise<{ id: number; title: string | null }[]>
     */
    findSeriesTitles(ids: number[]): Promise<{ id: number; title: string | null }[]>;
}
