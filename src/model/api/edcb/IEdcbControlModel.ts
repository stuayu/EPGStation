import * as apid from '../../../../api';

/**
 * EDCB の予約制御 (追加・変更・削除) のビジネスロジック。
 * edcb.allowControl が true かつ edcb.ctrlUrl が設定されているときだけ
 * EDCB (CtrlCmd) へ接続する
 */
export default interface IEdcbControlModel {
    /**
     * EDCB の予約一覧を制御用形式で返す (読み取り)
     * @return Promise<apid.EdcbControlReserves>
     */
    getReserves(): Promise<apid.EdcbControlReserves>;
    /**
     * EDCB の動作状況 (録画中など)・直近の通知 (チューナーのオープン失敗などのメッセージ)・
     * 起動中のチューナーの状態 (ドロップ・スクランブル・信号レベル) を返す。読み取り専用
     * @return Promise<apid.EdcbActivity>
     */
    getActivity(): Promise<apid.EdcbActivity>;
    /**
     * EDCB の更新通知の監視を始める (サービス起動時に呼ぶ)。制御が無効・未設定なら何もしない
     */
    startNotifyWatch(): void;
    /**
     * EDCB に予約を追加する。追加後、同じ局・同じイベントの予約 ID を引いて返す
     * (見つからなければ null)
     * @param option: apid.EdcbControlReserveAddOption
     * @return Promise<apid.EdcbControlReserveAddResult>
     */
    addReserve(option: apid.EdcbControlReserveAddOption): Promise<apid.EdcbControlReserveAddResult>;
    /**
     * EDCB の指定した予約を変更する。取得した予約オブジェクトをそのまま使い、
     * 指定された項目だけを書き換える
     * @param reserveId: number EDCB 側予約 ID
     * @param option: apid.EdcbControlReserveChgOption
     * @return Promise<void>
     */
    chgReserve(reserveId: number, option: apid.EdcbControlReserveChgOption): Promise<void>;
    /**
     * EDCB の指定した予約を削除する
     * @param reserveId: number EDCB 側予約 ID
     * @return Promise<void>
     */
    delReserve(reserveId: number): Promise<void>;
}
