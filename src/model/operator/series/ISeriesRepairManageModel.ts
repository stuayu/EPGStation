import type { SeriesRepairState } from '../../series/SeriesRepairPolicy';

/**
 * 自動メタデータ修復の対象範囲
 * - all: 話数・サブタイトル・放送回が欠落した録画と、未確定キューの録画すべて (定期実行の既定)
 * - series: 指定したシリーズにリンク済みの録画だけ (再試行待ちの録画も含めて処理する)
 * - recorded: 指定した録画だけ (再試行待ちの録画も含めて処理する)
 */
export type SeriesRepairScope = 'all' | 'series' | 'recorded';

export interface SeriesRepairOption {
    scope?: SeriesRepairScope;
    // scope: 'series' のとき必須
    seriesIds?: number[];
    // scope: 'recorded' のとき必須
    recordedIds?: number[];
}

export type SeriesRepairRunState = 'idle' | 'running' | 'completed' | 'canceled' | 'failed';

/**
 * 自動メタデータ修復の進捗・直近の実行結果
 */
export interface SeriesRepairStatus {
    state: SeriesRepairRunState;
    // 直近の実行の範囲 (一度も実行していなければ null)
    scope: SeriesRepairScope | null;
    startedAt: number | null;
    finishedAt: number | null;
    error: string | null;
    // 今回の実行の対象件数 (開始時に数えた件数。実行中に新しく欠落した録画は含まない)
    total: number;
    // 処理済み件数
    processed: number;
    // 補完が揃った
    succeeded: number;
    // 判定不能 (情報源に無い・未確定のまま・再試行の上限到達)
    noData: number;
    // 外部 API の一時障害。次回 nextAttemptAt 以降に再試行する
    transientFailed: number;
    // 手動確定・手動紐付けのため触らなかった
    manualLocked: number;
    // 録画またはシリーズが無くなっていて対象外
    excluded: number;
    // 録画中のため負荷を抑えて待った回数
    throttled: number;
    // 1 回の上限件数 (config の maxItemsPerRun) に達して止まったか。残りは次回の定期実行で処理する
    limitReached: boolean;
    // 直近に処理した録画 ID (再開位置の確認用)
    lastRecordedId: number;
    // 直近に完了した時刻 (永続化)。未実行なら null
    lastRunAt: number | null;
    // 次の定期実行予定時刻。定期実行が無効なら null
    nextRunAt: number | null;
    // 修復状態ごとの件数 (DB 上の全録画。画面表示用)
    stateCounts: Record<SeriesRepairState, number>;
}

export default interface ISeriesRepairManageModel {
    /**
     * 自動メタデータ修復を開始する (バックグラウンドで続けて処理する)。
     * 既に実行中なら現在の状態を返すのみ。他の保守ジョブ (バックフィル・放送回コメント修復) が走っている間は
     * SeriesMaintenanceIsBusy で拒否する
     * @param option: SeriesRepairOption
     * @return Promise<SeriesRepairStatus>
     */
    start(option?: SeriesRepairOption): Promise<SeriesRepairStatus>;

    /**
     * 進捗・直近の実行結果を返す
     * @return Promise<SeriesRepairStatus>
     */
    getStatus(): Promise<SeriesRepairStatus>;

    /**
     * 実行中の修復を止める。処理中の録画は完了させてから止まり、残りは次回の実行で続きから処理する
     * @return Promise<void>
     */
    cancel(): Promise<void>;

    /**
     * 録画完了・取り込み後の録画を次回の修復の対象として登録する (即時には実行しない)。
     * 紐付けが無い・話数未確定の録画だけが登録される (詳細は ISeriesRepairStateDB.enqueueIfIncomplete)
     * @param recordedId: number
     * @return Promise<boolean> 登録したら true
     */
    enqueueRecorded(recordedId: number): Promise<boolean>;

    /**
     * 起動後の初回実行と定期実行を予約する (config の seriesRepair.enable が false なら何もしない)
     */
    schedule(): void;
}
