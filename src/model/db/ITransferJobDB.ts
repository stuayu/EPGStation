import MediaTransferEvent from '../../db/entities/MediaTransferEvent';
import MediaTransferJob from '../../db/entities/MediaTransferJob';
import { TransferState } from '../transfer/TransferTypes';

/** 転送ジョブの一覧取得結果 */
export interface TransferJobPage {
    total: number;
    items: MediaTransferJob[];
}

/** 一覧の絞り込み */
export interface TransferJobPageOption {
    // 指定があれば、その状態の行だけ
    states?: TransferState[];
    offset: number;
    limit: number;
}

/**
 * 転送ジョブ (media_transfer_job / media_transfer_event) のアクセス。
 * 未完了ジョブの二重作成防止は insertJobIfNoUnfinished() がトランザクション内で検査する。
 */
export default interface ITransferJobDB {
    /**
     * id で 1 件取得する
     * @param id: number
     * @return Promise<MediaTransferJob | null>
     */
    findById(id: number): Promise<MediaTransferJob | null>;

    /**
     * 新しい順に一覧を取得する
     * @param option: TransferJobPageOption
     * @return Promise<TransferJobPage>
     */
    findPage(option: TransferJobPageOption): Promise<TransferJobPage>;

    /**
     * 指定した状態の行を作成順 (古い順) で取得する。再起動時の復旧と実行待ちに使う
     * @param states: TransferState[]
     * @return Promise<MediaTransferJob[]>
     */
    findByStates(states: TransferState[]): Promise<MediaTransferJob[]>;

    /**
     * 機器内の objectId について、未完了ジョブを 1 件取得する
     * @param deviceId: number
     * @param objectId: string
     * @return Promise<MediaTransferJob | null>
     */
    findUnfinishedByObject(deviceId: number, objectId: string): Promise<MediaTransferJob | null>;

    /**
     * 同じ (deviceId, objectId) の未完了ジョブが無いことを確かめてから挿入する。同一トランザクション内で行う。
     * @param job: MediaTransferJob 挿入する行 (id は未設定)
     * @param event: { state, message } 最初の履歴
     * @return Promise<MediaTransferJob> 挿入後の行
     * @throws TransferError ALREADY_UNFINISHED 未完了の同一ジョブがある
     */
    insertJobIfNoUnfinished(
        job: MediaTransferJob,
        event: { state: TransferState; message: string | null; at: number },
    ): Promise<MediaTransferJob>;

    /**
     * 行を保存する (id を持つ行は更新、無ければ挿入)
     * @param job: MediaTransferJob
     * @return Promise<MediaTransferJob>
     */
    saveJob(job: MediaTransferJob): Promise<MediaTransferJob>;

    /**
     * 一部の列だけを更新する。finalizeSent など、ほかの更新で上書きされては困る列の保存に使う
     * @param id: number
     * @param values: Partial<MediaTransferJob>
     * @return Promise<void>
     */
    updateJob(id: number, values: Partial<MediaTransferJob>): Promise<void>;

    /**
     * 状態遷移・出来事の履歴を追加する
     * @param jobId: number
     * @param event: { state, message, at }
     * @return Promise<void>
     */
    addEvent(jobId: number, event: { state: TransferState; message: string | null; at: number }): Promise<void>;

    /**
     * ジョブの履歴を古い順に取得する
     * @param jobId: number
     * @return Promise<MediaTransferEvent[]>
     */
    findEvents(jobId: number): Promise<MediaTransferEvent[]>;
}
