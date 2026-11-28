import * as apid from '../../../api';

/**
 * 放送回コメントの修復 (旧データの移し替え) を実行・再開・中断・ロールバックする (Operator 側)。
 * 実行は裏で進み、進捗は getStatus() で追う。実行は同時に 1 つだけ (ドライランを含む)
 */
export default interface ISeriesCommentRepairModel {
    /**
     * 修復を開始する。ドライラン (dryRun: true) は DB を変えず判定結果だけを作る。
     * 中断・失敗した実行が残っていれば、restart を付けない限りその続きから再開する
     * @param option: apid.SeriesCommentRepairOption
     * @return Promise<apid.SeriesCommentRepairStatus> 即座に返る現在の状態 (処理はバックグラウンドで継続する)
     */
    start(option?: apid.SeriesCommentRepairOption): Promise<apid.SeriesCommentRepairStatus>;

    /**
     * 進捗・最新の実行結果・実行履歴を返す
     * @return Promise<apid.SeriesCommentRepairStatus>
     */
    getStatus(): Promise<apid.SeriesCommentRepairStatus>;

    /**
     * 実行中の修復を中断する。処理中の作品は適用せず、完了した作品だけが残る (続きは再開できる)
     * @return Promise<void>
     */
    cancel(): Promise<void>;

    /**
     * 実行 1 回分の変更を変更前の状態へ戻す。最新の実行だけを対象にし、戻せない変更は conflicts に残す
     * @param runId: string 実行 ID
     * @return Promise<apid.SeriesCommentRepairRun> ロールバック結果を含む実行情報
     */
    rollback(runId: string): Promise<apid.SeriesCommentRepairRun>;
}
