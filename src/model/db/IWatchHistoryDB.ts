import WatchHistory from '../../db/entities/WatchHistory';
export interface UpsertWatchHistoryOption {
    videoFileId: number;
    recordedId: number;
    position: number;
    duration: number;
    status: WatchHistory['status'];
    updatedAt: number;
}
/**
 * 視聴履歴一覧の取得条件
 */
export interface FindWatchHistoryOption {
    limit: number;
    offset: number;
    // 指定すると視聴状態で絞り込む
    status?: WatchHistory['status'];
}

/**
 * 録画ごとの視聴完了回数の集計行
 */
export interface RecordedViewCountRow {
    recordedId: number;
    // 録画内の全ビデオファイルの完了回数の合計
    viewCount: number;
    // 最後に更新された視聴履歴の時刻 (同回数の並び順に使う)
    lastViewedAt: number;
}

export default interface IWatchHistoryDB {
    findByVideoFileId(id: number): Promise<WatchHistory | null>;
    upsert(o: UpsertWatchHistoryOption): Promise<WatchHistory>;
    findByVideoFileIds(ids: number[]): Promise<WatchHistory[]>;
    /**
     * 最後に視聴した順で視聴履歴を取得する
     * @param option: FindWatchHistoryOption
     * @return Promise<[WatchHistory[], number]> 履歴と総件数
     */
    findRecent(option: FindWatchHistoryOption): Promise<[WatchHistory[], number]>;
    /**
     * 録画ごとの視聴完了回数を集計する (録画中の録画は除き、回数 0 は含めない)
     * @return Promise<RecordedViewCountRow[]> 並び順は未定義
     */
    findViewCountsByRecorded(): Promise<RecordedViewCountRow[]>;
    deleteByVideoFileId(id: number): Promise<void>;
    deleteByRecordedId(recordedId: number): Promise<void>;
}
