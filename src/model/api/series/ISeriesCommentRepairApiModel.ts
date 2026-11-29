import * as apid from '../../../../api';

/**
 * 放送回コメントの修復 (旧データの移し替え) の WebAPI 向けモデル。
 * 実処理は Operator 側の ISeriesCommentRepairModel へ IPC で依頼する
 */
export default interface ISeriesCommentRepairApiModel {
    /**
     * 呼び出し元がシステム管理者か確認する。認証が無効なら誰でも通す
     * @param cookieHeader: string | undefined リクエストの Cookie ヘッダー
     * @return Promise<void> 管理者でなければ Unauthorized / Forbidden を投げる
     */
    assertAdmin(cookieHeader: string | undefined): Promise<void>;

    /**
     * 修復を開始する (ドライランを含む)。実行中の場合は現在の状態を返すのみ
     * @param option: apid.SeriesCommentRepairOption
     */
    start(option: apid.SeriesCommentRepairOption): Promise<apid.SeriesCommentRepairStatus>;

    /**
     * 進捗・最新の実行結果・実行履歴を取得する
     */
    getStatus(): Promise<apid.SeriesCommentRepairStatus>;

    /**
     * 実行中の修復を中断する
     */
    cancel(): Promise<void>;

    /**
     * 実行 1 回分の変更を変更前の状態へ戻す
     * @param runId: string
     */
    rollback(runId: string): Promise<apid.SeriesCommentRepairRun>;
}
