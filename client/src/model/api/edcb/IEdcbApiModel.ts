import type * as apid from '../../../../../api';

/**
 * EDCB 連携の API (/api/edcb/*)。管理者専用。
 * 形は api.d.ts (サーバの api.yml / ルートと一致)。
 * GET は取り込み計画と対応づけ予定を返すだけで DB を変更しない。
 */
export default interface IEdcbApiModel {
    /**
     * EDCB 連携の実効状態を取得する (読み取り専用)
     * configured = edcb.url が設定されているか、showReserves = 予約の表示、allowImport = 予約の取り込みの許可
     * @return Promise<apid.EdcbStatus>
     */
    getStatus(): Promise<apid.EdcbStatus>;
    /**
     * EDCB の予約取り込み計画を取得する (読み取り専用)
     * 503 = edcb.url 未設定または URL が http/https 以外、502 = EDCB との通信・応答パースに失敗
     * @return Promise<apid.EdcbReserves>
     */
    getReserves(): Promise<apid.EdcbReserves>;
    /**
     * 指定した EDCB 側予約 ID を取り込む。実行時に取得し直して計画を再計算し、
     * importable のものだけを手動予約として登録する。1 件の失敗で残りを止めない
     * @param ids: number[] EDCB 側予約 ID (重複は 1 回だけ処理される)
     * @return Promise<apid.EdcbReserveImportResult>
     */
    importReserves(ids: number[]): Promise<apid.EdcbReserveImportResult>;
    /**
     * EDCB 録画情報のドロップ対応づけ予定を取得する (読み取り専用)
     * @return Promise<apid.EdcbDrops>
     */
    getDrops(): Promise<apid.EdcbDrops>;
    /**
     * 対応づけ予定をドロップログとして保存する。実行時に取得し直す
     * @return Promise<apid.EdcbDropSyncResult>
     */
    syncDrops(): Promise<apid.EdcbDropSyncResult>;
    /**
     * EDCB の録画結果の一覧 (新しい順。状態・失敗の件数つき)。読み取り専用。
     * edcb.allowControl が false のときは 403、通信失敗は 502
     * @param option: { filter?: 'all' | 'problem' | 'error'; limit?: number; offset?: number }
     * @return Promise<apid.EdcbRecResults>
     */
    getControlResults(option?: { filter?: 'all' | 'problem' | 'error'; limit?: number; offset?: number }): Promise<apid.EdcbRecResults>;
    /**
     * EDCB の録画結果 1 件の詳細 (ドロップログと番組情報つき)。無ければ 404
     * @param id: number
     * @return Promise<apid.EdcbRecResultDetail>
     */
    getControlResult(id: number): Promise<apid.EdcbRecResultDetail>;
    /**
     * EDCB の自動予約 (EPG 自動予約と曜日指定の自動予約) の一覧。読み取り専用
     * @return Promise<apid.EdcbAutoAdds>
     */
    getControlAutoAdds(): Promise<apid.EdcbAutoAdds>;
    /**
     * EDCB の動作状況 (通常 / 録画中 / EPG 取得中)・直近の通知 (チューナーのオープン失敗などのメッセージ)・
     * 起動中のチューナーの状態を取得する (読み取り専用)。edcb.allowControl が false のときは 403、通信失敗は 502
     * @return Promise<apid.EdcbActivity>
     */
    getControlActivity(): Promise<apid.EdcbActivity>;
    /**
     * EDCB の予約一覧を制御用形式で取得する (読み取り専用)。
     * edcb.allowControl が true でないときは 403、通信失敗は 502
     * @return Promise<apid.EdcbControlReserves>
     */
    getControlReserves(): Promise<apid.EdcbControlReserves>;
    /**
     * EDCB に予約を追加する。成功は 201 { reserveId | null }。
     * 404 = EDCB の番組表と不一致・局なし、409 = 予約済み、403 = 未許可、502 = 通信失敗
     * @param option: apid.EdcbControlReserveAddOption
     * @return Promise<apid.EdcbControlReserveAddResult>
     */
    addControlReserve(option: apid.EdcbControlReserveAddOption): Promise<apid.EdcbControlReserveAddResult>;
    /**
     * EDCB の予約を変更する。指定した項目だけを置き換える (他は変えない)
     * @param reserveId: number
     * @param option: apid.EdcbControlReserveChgOption
     * @return Promise<void>
     */
    chgControlReserve(reserveId: number, option: apid.EdcbControlReserveChgOption): Promise<void>;
    /**
     * EDCB の予約を削除する
     * @param reserveId: number
     * @return Promise<void>
     */
    delControlReserve(reserveId: number): Promise<void>;
}
