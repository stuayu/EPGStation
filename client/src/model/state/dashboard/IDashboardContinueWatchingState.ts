import * as apid from '../../../../../api';

export interface DashboardNextEpisode {
    recorded: apid.RecordedItem;
    videoFile: apid.VideoFile;
    label: string;
}

export default interface IDashboardContinueWatchingState {
    fetchData(): Promise<void>;
    invalidate(): void;
    /**
     * 続きの一覧または次話の一覧が変わったときに呼ばれるリスナーを登録する
     * @param listener: 更新時に呼ばれる関数 (メソッドを渡す)
     */
    subscribe(listener: () => void): void;
    /**
     * subscribe で登録したリスナーを外す
     * @param listener: subscribe と同じ関数
     */
    unsubscribe(listener: () => void): void;
    isAvailable(): boolean;
    getContinueWatching(): apid.WatchHistoryRecord[];
    getNextEpisodes(): DashboardNextEpisode[];
}
