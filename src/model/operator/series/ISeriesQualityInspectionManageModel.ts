import type IIPCServer from '../../ipc/IIPCServer';

/**
 * IIPCServer を遅延取得する provider。IPCServer が本ジョブを注入するため、直接注入すると循環になる (RecorderModelProvider と同じ流儀)
 */
export type IIPCServerProvider = () => Promise<IIPCServer>;

/**
 * 録画品質の自動検査の対象範囲
 * - all: 全録画の動画ファイル (定期実行の既定。変化していないファイルは stat だけで飛ばす)
 * - series: 指定したシリーズにリンク済みの録画だけ
 * - recorded: 指定した録画だけ
 */
export type SeriesQualityInspectionScope = 'all' | 'series' | 'recorded';

export interface SeriesQualityInspectionOption {
    scope?: SeriesQualityInspectionScope;
    // scope: 'series' のとき必須
    seriesIds?: number[];
    // scope: 'recorded' のとき必須
    recordedIds?: number[];
}

export type SeriesQualityInspectionRunState = 'idle' | 'running' | 'completed' | 'canceled' | 'failed';

/**
 * 録画品質の自動検査の進捗・直近の実行結果
 */
export interface SeriesQualityInspectionStatus {
    state: SeriesQualityInspectionRunState;
    // 直近の実行の範囲 (一度も実行していなければ null)
    scope: SeriesQualityInspectionScope | null;
    startedAt: number | null;
    finishedAt: number | null;
    error: string | null;
    // 今回の実行で候補になった動画ファイル数 (開始時に数えた件数)
    total: number;
    // 検査を試みた件数 (maxItemsPerRun の対象。ffprobe を呼んだもの・保存先の確認で止めたもの)
    processed: number;
    // 検査が完了した件数
    inspected: number;
    // 検査済みで変化がない、または再試行期限内のため触らなかった件数
    skipped: number;
    // ffprobe のタイムアウトなど一時失敗の件数 (次回以降に再試行する)
    transientFailed: number;
    // 保存先のディレクトリが見えない件数 (削除扱いにせず再試行待ちにする)
    storageOffline: number;
    // ffprobe の失敗・ファイル欠落で解析に失敗した件数
    analysisFailed: number;
    // 対象外にした件数 (検査中に録画や動画ファイルが無くなった)
    excluded: number;
    // 録画・エンコード・配信の負荷を避けるため待った回数
    throttled: number;
    // 1 回の上限件数に達して止まったか。残りは次回の定期実行で続きから処理する
    limitReached: boolean;
    // 直近に処理した動画ファイル ID
    lastVideoFileId: number;
    lastRunAt: number | null;
    nextRunAt: number | null;
    // 検査状態ごとの件数 (DB 上の全動画ファイル。画面表示用)
    stateCounts: Record<string, number>;
}

export default interface ISeriesQualityInspectionManageModel {
    /**
     * 録画品質の自動検査を開始する (バックグラウンドで続けて処理する)。
     * 既に実行中なら現在の状態を返すのみ。修復・バックフィル・放送回コメント修復が走っている間は SeriesMaintenanceIsBusy で拒否する
     * @param option: SeriesQualityInspectionOption
     * @return Promise<SeriesQualityInspectionStatus>
     */
    start(option?: SeriesQualityInspectionOption): Promise<SeriesQualityInspectionStatus>;

    /**
     * 進捗・直近の実行結果・検査状態の件数を返す
     * @return Promise<SeriesQualityInspectionStatus>
     */
    getStatus(): Promise<SeriesQualityInspectionStatus>;

    /**
     * 実行中の検査を止める。処理中のファイルが終わった時点で止まり、残りは次回の実行で続きから処理する
     * @return Promise<void>
     */
    cancel(): Promise<void>;

    /**
     * 起動後の初回実行と定期実行を予約する (config の seriesQualityInspection.enable が false なら何もしない)
     */
    schedule(): void;
}
