import * as apid from '../../../../api';
import { TransferJobView, TransferState } from '../../transfer/TransferTypes';
import { TransferPreviewOption } from '../../transfer/ITransferJobManageModel';

/** 転送ジョブの一覧の入力 */
export interface TransferListOption {
    states?: TransferState[];
    offset: number;
    limit: number;
}

/** 転送ジョブ API (Service)。読み取りは DB、操作は Operator へ IPC で依頼する */
export default interface ITransferApiModel {
    list(option: TransferListOption): Promise<{ total: number; items: TransferJobView[] }>;
    detail(jobId: number): Promise<{ job: TransferJobView; events: apid.TransferEvent[] }>;
    preview(option: TransferPreviewOption & { acknowledgeWarnings?: boolean }): Promise<unknown>;
    create(option: TransferPreviewOption & { acknowledgeWarnings: boolean }): Promise<TransferJobView[]>;
    cancel(jobId: number): Promise<TransferJobView>;
    retry(jobId: number): Promise<TransferJobView>;
    /** 確認待ち (RECOVERY_REQUIRED) の Move の最終化をやり直す。結果は状態の変化で知る */
    resume(jobId: number): Promise<TransferJobView>;
    resolve(jobId: number, action: 'complete' | 'fail'): Promise<TransferJobView>;
    startReceive(interfaceAddress: string): Promise<unknown>;
    stopReceive(): Promise<{ stopped: boolean }>;
    receiveStatus(): Promise<unknown>;
}
