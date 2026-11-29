import { TransferJobDetail, TransferJobQuery, TransferProgressPayload, TransferJobView } from '../../api/transfer/TransferTypes';

/**
 * 転送ジョブの一覧状態。Socket.IO の進捗通知を一覧へ反映する
 */
export default interface ITransferJobState {
    /**
     * 一覧を取り直す (append = true なら続きのページを追加する)
     * @param query: TransferJobQuery
     * @param append: boolean
     * @return Promise<void>
     */
    fetchJobs(query: TransferJobQuery, append: boolean): Promise<void>;
    getJobs(): TransferJobView[];
    getTotal(): number;
    /**
     * 進捗通知を反映する。一覧に無いジョブだったら false (呼び出し側が一覧を取り直す)
     * @param payload: TransferProgressPayload
     * @return boolean
     */
    applyProgress(payload: TransferProgressPayload): boolean;
    /**
     * 詳細 (ジョブとイベント) を取得する
     * @param id: number
     * @return Promise<TransferJobDetail>
     */
    fetchJobDetail(id: number): Promise<TransferJobDetail>;
}
