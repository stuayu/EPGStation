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
}
