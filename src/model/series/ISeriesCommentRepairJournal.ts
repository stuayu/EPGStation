import { SeriesBroadcastSnapshot } from '../db/ISeriesBroadcastDB';

/**
 * 放送回コメントの修復 1 回分の変更履歴 1 件。ロールバックは記録の逆順に「変更前の値へ戻す」だけで済むように、
 * 変更前の値と適用後の値 (照合用) を持つ
 */
export type RepairJournalEntry =
    // 修復で新規作成した放送回。ロールバックでは内容が変わっていなければ削除する
    | { kind: 'broadcast'; action: 'created'; id: number; afterUpdatedAt: number }
    // 既存の放送回を更新した。ロールバックでは変更前の内容へ戻す
    | { kind: 'broadcast'; action: 'updated'; id: number; before: SeriesBroadcastSnapshot; afterUpdatedAt: number }
    // 録画の放送回 (broadcastId) を付け替えた
    | { kind: 'link'; recordedId: number; before: number | null; after: number }
    // 話数コメントを移行して空にした (適用後は comment / commentSource とも null)
    | { kind: 'episode'; episodeId: number; before: { comment: string; commentSource: string | null } };

/**
 * 修復の変更履歴をファイルへ永続化する。
 * 1 作品分の変更を適用する前に追記し、ロールバックはこの記録を逆順にたどる。
 * 録画の件数に比例して大きくなるため app_setting (全件読みの設定テーブル) には入れない
 */
export default interface ISeriesCommentRepairJournal {
    /**
     * 変更履歴を追記する (記録は呼び出し順に並ぶ)
     * @param runId: string 実行 ID
     * @param entries: RepairJournalEntry[]
     * @return Promise<void>
     */
    append(runId: string, entries: RepairJournalEntry[]): Promise<void>;
    /**
     * 実行 1 回分の変更履歴を追記順で読む。記録が無い場合は空配列
     * @param runId: string 実行 ID
     * @return Promise<RepairJournalEntry[]>
     */
    readAll(runId: string): Promise<RepairJournalEntry[]>;
    /**
     * 実行 1 回分の変更履歴を削除する (ロールバック完了後)
     * @param runId: string 実行 ID
     * @return Promise<void>
     */
    remove(runId: string): Promise<void>;
}
