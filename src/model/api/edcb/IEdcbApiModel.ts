import * as apid from '../../../../api';

export default interface IEdcbApiModel {
    /**
     * EDCB 連携の実効状態を返す (設定は実行のたびに読み直す)
     * @return Promise<apid.EdcbStatus>
     */
    getStatus(): Promise<apid.EdcbStatus>;
    /**
     * EDCB の予約取り込み計画を取得する (DB は変更しない)
     * @return Promise<apid.EdcbReserves>
     */
    getReserves(): Promise<apid.EdcbReserves>;
    /**
     * 指定した EDCB 予約 ID を実行時に取得し直して取り込む。
     * edcb.allowImport が true でないときは EdcbImportNotAllowed で拒否する
     * @param ids: number[] EDCB 側予約 ID
     * @return Promise<apid.EdcbReserveImportResult>
     */
    importReserves(ids: number[]): Promise<apid.EdcbReserveImportResult>;
    /**
     * 予約の引き継ぎ用の取り込み。allowImport の許可なしで取り込む (EDCB の予約を無効にして二重録画を避ける前提)。
     * API には出さず、引き継ぎ (EdcbTakeoverModel) だけが使う
     * @param ids: number[]
     * @return Promise<apid.EdcbReserveImportResult>
     */
    takeoverImport(ids: number[]): Promise<apid.EdcbReserveImportResult>;
    /**
     * EDCB 録画情報のドロップ対応づけ予定を取得する (DB は変更しない)
     * @return Promise<apid.EdcbDrops>
     */
    getDrops(): Promise<apid.EdcbDrops>;
    /**
     * 対応づけ予定をドロップログとして保存する
     * @return Promise<apid.EdcbDropSyncResult>
     */
    syncDrops(): Promise<apid.EdcbDropSyncResult>;
}
