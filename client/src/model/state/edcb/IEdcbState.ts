import type * as apid from '../../../../../api';

/**
 * EDCB 連携の一覧状態。
 * 予約の取り込み計画とドロップの対応づけ予定を保持する。両方とも読み取り専用の取得で、
 * 実行 (取り込み・同期) は API モデルへそのまま通す
 */
export default interface IEdcbState {
    /**
     * 予約の取り込み計画を取り直す (開始日時の昇順に並べ替える)
     * @return Promise<apid.EdcbReservePlanItem[]>
     */
    fetchReserves(): Promise<apid.EdcbReservePlanItem[]>;
    getReserves(): apid.EdcbReservePlanItem[];
    /**
     * ドロップの対応づけ予定を取り直す
     * @return Promise<apid.EdcbDropPlanItem[]>
     */
    fetchDrops(): Promise<apid.EdcbDropPlanItem[]>;
    getDrops(): apid.EdcbDropPlanItem[];
    /**
     * 選んだ EDCB 側予約 ID を取り込む
     * @param ids: number[]
     * @return Promise<apid.EdcbReserveImportResult>
     */
    importReserves(ids: number[]): Promise<apid.EdcbReserveImportResult>;
    /**
     * 対応づけ予定をドロップログとして保存する
     * @return Promise<apid.EdcbDropSyncResult>
     */
    syncDrops(): Promise<apid.EdcbDropSyncResult>;
}
