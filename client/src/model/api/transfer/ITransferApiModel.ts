import type {
    TransferCreateBody,
    TransferJob,
    TransferJobDetail,
    TransferJobPage,
    TransferJobQuery,
    TransferPreview,
    TransferReceiveBody,
    TransferRequestBody,
} from './TransferTypes';

/**
 * 転送ジョブの API (/api/transfers)。管理者専用。
 * 契約: doc/next-gen/CONTRACTS.md §6。受信の API は契約に無いため仮置き (TransferTypes.ts 参照)
 */
export default interface ITransferApiModel {
    /**
     * ジョブ一覧を取得する
     * @param query: TransferJobQuery
     * @return Promise<TransferJobPage>
     */
    list(query: TransferJobQuery): Promise<TransferJobPage>;
    /**
     * ジョブの詳細とイベントを取得する
     * @param id: number
     * @return Promise<TransferJobDetail>
     */
    get(id: number): Promise<TransferJobDetail>;
    /**
     * 警告を含む事前確認を取得する (実行はしない)
     * @param input: TransferRequestBody
     * @return Promise<TransferPreview>
     */
    preview(input: TransferRequestBody): Promise<TransferPreview>;
    /**
     * 転送ジョブを作成する。警告があるときは acknowledgeWarnings: true が必須
     * @param input: TransferCreateBody
     * @return Promise<TransferJob[]>
     */
    create(input: TransferCreateBody): Promise<TransferJob[]>;
    /**
     * ジョブを取り消す (最終化を送るまで)
     * @param id: number
     * @return Promise<void>
     */
    cancel(id: number): Promise<void>;
    /**
     * 失敗・取消のジョブを再試行する
     * @param id: number
     * @return Promise<void>
     */
    retry(id: number): Promise<void>;
    /**
     * 要確認 (RECOVERY_REQUIRED) のジョブを手動で解決する
     * @param id: number
     * @return Promise<void>
     */
    resolve(id: number): Promise<void>;
    /**
     * ダビング受信 (宛先の待受) を開始する
     * @param input: TransferReceiveBody
     * @return Promise<void>
     */
    startReceive(input: TransferReceiveBody): Promise<void>;
    /**
     * ダビング受信を停止する
     * @return Promise<void>
     */
    stopReceive(): Promise<void>;
}
