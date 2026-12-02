import type * as apid from '../../../../../api';
import type { TransferJobQuery } from './TransferTypes';

/**
 * 転送ジョブの API (/api/transfers)。管理者専用。
 * 形は api.d.ts (サーバの api.yml / ルートと一致)。
 */
export default interface ITransferApiModel {
    /**
     * ジョブ一覧を取得する (新しい順)
     * @param query: TransferJobQuery
     * @return Promise<apid.TransferJobPage>
     */
    list(query: TransferJobQuery): Promise<apid.TransferJobPage>;
    /**
     * ジョブの詳細 (job と events) を取得する
     * @param id: number
     * @return Promise<apid.TransferJobDetail>
     */
    get(id: number): Promise<apid.TransferJobDetail>;
    /**
     * 警告・拒否を含む事前確認を取得する (転送はしない)
     * @param input: apid.TransferPreviewOption
     * @return Promise<apid.TransferPreviewResult>
     */
    preview(input: apid.TransferPreviewOption): Promise<apid.TransferPreviewResult>;
    /**
     * 転送ジョブを作成する。警告があるときは acknowledgeWarnings: true が必要
     * @param input: apid.TransferCreateOption
     * @return Promise<apid.TransferJob[]> 作成したジョブ
     */
    create(input: apid.TransferCreateOption): Promise<apid.TransferJob[]>;
    /**
     * ジョブを取り消す (最終化を送るまで)
     * @param id: number
     * @return Promise<apid.TransferJob> 更新後のジョブ
     */
    cancel(id: number): Promise<apid.TransferJob>;
    /**
     * 失敗・取消のジョブを再試行する
     * @param id: number
     * @return Promise<apid.TransferJob> 更新後のジョブ
     */
    retry(id: number): Promise<apid.TransferJob>;
    /**
     * 確認待ち (RECOVERY_REQUIRED) の Move の最終化をやり直す。結果は状態の変化で知る。
     * 409 = 再開できない (状態・再開情報なし・同じ機器で転送中)、503 = 通信用プロセスが利用できない
     * @param id: number
     * @return Promise<apid.TransferJob>
     */
    resume(id: number): Promise<apid.TransferJob>;
    /**
     * 要確認 (RECOVERY_REQUIRED) のジョブを手動で解決する。complete は保存済みファイルを取り込み、fail は失敗として閉じる
     * @param id: number
     * @param action: 'complete' | 'fail'
     * @return Promise<apid.TransferJob> 更新後のジョブ
     */
    resolve(id: number, action: apid.TransferResolveOption['action']): Promise<apid.TransferJob>;
    /**
     * ダビング受信 (宛先の待受) を開始する
     * @param input: apid.TransferReceiveStartOption
     * @return Promise<apid.TransferReceiveStatus> 開始後の受信状態
     */
    startReceive(input: apid.TransferReceiveStartOption): Promise<apid.TransferReceiveStatus>;
    /**
     * ダビング受信を停止する
     * @return Promise<{ stopped: boolean }>
     */
    stopReceive(): Promise<{ stopped: boolean }>;
    /**
     * ダビング受信の状態を取得する (受信中でなければ null)
     * @return Promise<apid.TransferReceiveStatus | null>
     */
    getReceiveStatus(): Promise<apid.TransferReceiveStatus | null>;
}
