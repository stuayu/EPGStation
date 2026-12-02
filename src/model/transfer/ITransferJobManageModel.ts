import { TransferMode, TransferPreviewResult } from './TransferTypes';

/** 事前確認の入力 */
export interface TransferPreviewOption {
    deviceId: number;
    objectIds: string[];
    mode: TransferMode;
    // 1 始まり。省略・null は既定 (原本)
    resourceIndex?: number | null;
}

/** 作成の入力 (警告があるときは acknowledgeWarnings が true でなければ拒否する) */
export interface TransferCreateOption extends TransferPreviewOption {
    acknowledgeWarnings: boolean;
}

/** ダビング受信の状態 */
export interface TransferReceiveStatus {
    receiveId: string;
    interface: string;
    port: number;
    baseUrl: string | null;
    allowedSourceCount: number;
    startedAt: number;
}

/**
 * レコーダーとの転送ジョブを管理する (Operator のみが持つ)。
 * 機器ごと同時 1 件・全体は transfer.maxConcurrent・録画中は新規開始を待つ。
 */
export default interface ITransferJobManageModel {
    /**
     * sidecar の通知を購読し、定期の実行待ちを開始する。再起動時の復旧を非同期に行う
     */
    start(): void;

    /**
     * 定期処理を止める。実行中の転送は止めない (sidecar の停止で sidecar 側が取り消す)
     * @return Promise<void>
     */
    stop(): Promise<void>;

    /**
     * 事前確認を行う (機器へ probe を送るが、Move はしない)
     * @param option: TransferPreviewOption
     * @return Promise<TransferPreviewResult>
     */
    preview(option: TransferPreviewOption): Promise<TransferPreviewResult>;

    /**
     * 転送ジョブを作成する (QUEUED)。事前確認で拒否された項目があれば作らない
     * @param option: TransferCreateOption
     * @return Promise<number[]> 作成したジョブ id
     */
    create(option: TransferCreateOption): Promise<number[]>;

    /**
     * 転送を取り消す。FINALIZE 送信後は拒否する
     * @param jobId: number
     * @return Promise<void>
     */
    cancel(jobId: number): Promise<void>;

    /**
     * 失敗・取消のジョブを新しい試行で実行し直す。完了済みの転送の取り込みだけの失敗は、ファイルを使って登録し直す
     * @param jobId: number
     * @return Promise<void>
     */
    retry(jobId: number): Promise<void>;

    /**
     * 確認待ち (RECOVERY_REQUIRED) の Move を再開する。受信済みのデータは再取得せず、最終化だけを機器へやり直す。
     * 再開情報 (sidecar の転送 ID と保存先) が残っているジョブだけが対象で、結果は状態の変化 (VERIFYING → COMPLETED) で知る。
     * 機器が最終化の結果を受け付けない場合は確認待ちのまま残り、イベントにその旨を記録する。受信ジョブは対象外。
     * @param jobId: number
     * @return Promise<void>
     * @throws TransferError NOT_RESUMABLE (状態・種類・実行中) / RESUME_UNAVAILABLE (再開情報なし) / DEVICE_BUSY (同じ機器で転送中) / SIDECAR_UNAVAILABLE
     */
    resume(jobId: number): Promise<void>;

    /**
     * 手動解決 (RECOVERY_REQUIRED のみ)。complete はファイルを取り込み、fail は失敗として閉じる
     * @param jobId: number
     * @param action: 'complete' | 'fail'
     * @return Promise<void>
     */
    resolve(jobId: number, action: 'complete' | 'fail'): Promise<void>;

    /**
     * ダビング受信を開始する。待受は指定の LAN IPv4 だけ、送信元は登録済み機器のアドレスだけ
     * @param interfaceAddress: string
     * @return Promise<TransferReceiveStatus>
     */
    startReceive(interfaceAddress: string): Promise<TransferReceiveStatus>;

    /**
     * ダビング受信を止める
     * @return Promise<{ stopped: boolean }>
     */
    stopReceive(): Promise<{ stopped: boolean }>;

    /**
     * 受信中の状態を返す。受信していなければ null
     * @return TransferReceiveStatus | null
     */
    getReceiveStatus(): TransferReceiveStatus | null;
}
