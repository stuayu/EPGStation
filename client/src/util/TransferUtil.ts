import type * as apid from '../../../api';
import type { TransferJobView } from '../model/api/transfer/TransferTypes';

/**
 * 転送ジョブの表示・進捗計算・操作の可否を決める純粋関数群。I/O を行わない。
 * 状態の意味はサーバ (src/model/transfer/TransferStateMachine.ts) と doc/next-gen/CONTRACTS.md §6 に従う。
 */

type TransferState = apid.TransferState;

/** 状態の日本語表示 */
export const TRANSFER_STATUS_LABELS: Record<TransferState, string> = {
    QUEUED: '待機中',
    PREPARING: '準備中',
    TRANSFERRING: '転送中',
    VERIFYING: '検証中',
    FINALIZING: '最終化中',
    COMPLETED: '完了',
    FAILED: '失敗',
    CANCELLED: '取消済み',
    RECOVERY_REQUIRED: '要確認',
};

/** 種別の日本語表示 */
export const TRANSFER_MODE_LABELS: Record<apid.TransferMode, string> = {
    move: 'Move (取り込み)',
    stream: 'ストリーム保存',
    copy: 'コピー',
    receive: '受信 (ダビング)',
};

/** 進行中として扱う状態 (完了・失敗・取消・要確認は含めない) */
const ACTIVE_STATUSES: readonly TransferState[] = ['QUEUED', 'PREPARING', 'TRANSFERRING', 'VERIFYING', 'FINALIZING'];

/** 取り消しを受け付ける状態 (最終化前に限る。最終化要求後は finalizeSent で止める) */
const CANCELLABLE_STATUSES: readonly TransferState[] = ['QUEUED', 'PREPARING', 'TRANSFERRING', 'VERIFYING'];

/**
 * 進行中か
 * @param status: TransferState
 * @return boolean
 */
export const isActiveTransferStatus = (status: TransferState): boolean => ACTIVE_STATUSES.includes(status);

/**
 * 進捗率 (0〜100)。総量が不明・0 のときは null (進捗率を捏造しない)
 * @param transferred: number
 * @param total: number | null
 * @return number | null
 */
export const calcTransferPercent = (transferred: number, total: number | null): number | null => {
    if (total === null || total <= 0) {
        return null;
    }

    return Math.min(100, Math.max(0, (transferred / total) * 100));
};

/**
 * バイト数の表示 (1024 基準)。負や非有限は —
 * @param bytes: number | null
 * @return string
 */
export const formatTransferBytes = (bytes: number | null): string => {
    if (bytes === null || Number.isFinite(bytes) === false || bytes < 0) {
        return '—';
    }

    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let value = bytes;
    let unit = 0;
    while (value >= 1024 && unit < units.length - 1) {
        value /= 1024;
        unit++;
    }

    return unit === 0 ? `${value} B` : `${value.toFixed(1)} ${units[unit]}`;
};

/**
 * 速度の表示 (バイト / 秒)。速度が不明・0 以下は —
 * @param bytesPerSec: number | null
 * @return string
 */
export const formatBytesPerSec = (bytesPerSec: number | null): string => {
    if (bytesPerSec === null || bytesPerSec <= 0) {
        return '—';
    }

    return `${formatTransferBytes(bytesPerSec)}/s`;
};

/**
 * 残り時間 (秒) の見積もり。総量・速度のどちらかが無ければ null
 * @param transferred: number
 * @param total: number | null
 * @param bytesPerSec: number | null
 * @return number | null
 */
export const calcRemainingSeconds = (transferred: number, total: number | null, bytesPerSec: number | null): number | null => {
    if (total === null || total <= 0 || bytesPerSec === null || bytesPerSec <= 0) {
        return null;
    }
    if (transferred >= total) {
        return 0;
    }

    return Math.ceil((total - transferred) / bytesPerSec);
};

/**
 * 残り時間の表示。概算であることが分かるように「約」を付ける
 * @param seconds: number | null
 * @return string
 */
export const formatRemainingTime = (seconds: number | null): string => {
    if (seconds === null) {
        return '残り時間 —';
    }
    if (seconds < 60) {
        return `残り 約 ${seconds} 秒`;
    }
    if (seconds < 3600) {
        return `残り 約 ${Math.ceil(seconds / 60)} 分`;
    }
    const hour = Math.floor(seconds / 3600);
    const minute = Math.ceil((seconds % 3600) / 60);

    return `残り 約 ${hour} 時間 ${minute} 分`;
};

/** 進捗通知を反映した結果 */
export interface MergeProgressResult {
    jobs: TransferJobView[];
    /** 一覧に該当ジョブがあったか。無ければ呼び出し側が一覧を取り直す */
    found: boolean;
}

/**
 * Socket.IO の進捗通知 (transferProgress) を一覧へ反映する。通知の総量が null なら既存の総量を残す。
 * 元の配列は変えない (新しい配列を返す)
 * @param jobs: TransferJobView[]
 * @param payload: apid.TransferProgressEvent
 * @return MergeProgressResult
 */
export const mergeTransferProgress = (jobs: TransferJobView[], payload: apid.TransferProgressEvent): MergeProgressResult => {
    const found = jobs.some(job => job.id === payload.id);
    if (found === false) {
        return { jobs, found };
    }

    const merged = jobs.map(job => {
        if (job.id !== payload.id) {
            return job;
        }

        return {
            ...job,
            state: payload.state,
            transferredBytes: payload.transferredBytes,
            totalBytes: payload.totalBytes ?? job.totalBytes,
            bytesPerSec: payload.bytesPerSec,
        };
    });

    return { jobs: merged, found };
};

/** 操作の可否と、できないときの理由 */
export interface JobActionAvailability {
    available: boolean;
    reason: string | null;
}

/**
 * 取り消しの可否。最終化 (FINALIZE) を送った後は取り消せない
 * @param job: { state: TransferState; finalizeSent: boolean }
 * @return JobActionAvailability
 */
export const getCancelAvailability = (job: { state: TransferState; finalizeSent: boolean }): JobActionAvailability => {
    if (job.finalizeSent === true) {
        return { available: false, reason: '最終化 (FINALIZE) を送信した後は取り消せません' };
    }
    if (CANCELLABLE_STATUSES.includes(job.state) === false) {
        return { available: false, reason: 'この状態では取り消せません' };
    }

    return { available: true, reason: null };
};

/**
 * 再試行の可否。失敗・取消のジョブだけ。最終化を送った後の失敗は、機器のコピー回数を確認するまで再試行させない
 * @param job: { state: TransferState; finalizeSent: boolean }
 * @return JobActionAvailability
 */
export const getRetryAvailability = (job: { state: TransferState; finalizeSent: boolean }): JobActionAvailability => {
    if (job.state !== 'FAILED' && job.state !== 'CANCELLED') {
        return { available: false, reason: '失敗または取り消したジョブだけ再試行できます' };
    }
    if (job.finalizeSent === true) {
        return {
            available: false,
            reason: '最終化を送った後の失敗は、機器のコピー回数を確認するまで再試行できません',
        };
    }

    return { available: true, reason: null };
};

/**
 * 要確認 (RECOVERY_REQUIRED) の Move の再開の可否。受信済みのデータの最終化をやり直す。
 * 再開情報が残っているかはサーバが判断する (残っていなければ 409 で理由を返す)。受信ジョブは対象外
 * @param job: { state: TransferState; mode: TransferMode }
 * @return JobActionAvailability
 */
export const getResumeAvailability = (job: { state: TransferState; mode: apid.TransferMode }): JobActionAvailability => {
    if (job.state !== 'RECOVERY_REQUIRED') {
        return { available: false, reason: '要確認の状態のジョブだけ再開できます' };
    }
    if (job.mode === 'receive') {
        return { available: false, reason: 'ダビング受信は再開できません (手動で解決してください)' };
    }

    return { available: true, reason: null };
};

/**
 * 再開の失敗を利用者向けの文言にする (サーバの 409 / 503 のコード別)
 * @param status: number | null HTTP ステータス
 * @param code: string | null 応答の message (NOT_RESUMABLE / RESUME_UNAVAILABLE / DEVICE_BUSY など)
 * @return string
 */
export const describeResumeFailure = (status: number | null, code: string | null): string => {
    if (status === 503) {
        return 'DLNA の通信用プロセスが利用できないため、再開できません';
    }
    switch (code) {
        case 'RESUME_UNAVAILABLE':
            return '再開に必要な情報が残っていません。機器のコピー回数を確認して、手動で解決してください';
        case 'DEVICE_BUSY':
            return '同じ機器で別の転送が動いています。終わってから再開してください';
        case 'NOT_RESUMABLE':
            return 'このジョブは再開できません (すでに再開中か、状態が変わりました)';
        default:
            return '再開を開始できませんでした';
    }
};

/**
 * 要確認 (RECOVERY_REQUIRED) の手動解決の可否
 * @param job: { state: TransferState }
 * @return JobActionAvailability
 */
export const getResolveAvailability = (job: { state: TransferState }): JobActionAvailability => {
    if (job.state !== 'RECOVERY_REQUIRED') {
        return { available: false, reason: '要確認の状態のジョブだけ手動で解決できます' };
    }

    return { available: true, reason: null };
};

/**
 * 受信の待受アドレスとして正しい IPv4 か (0.0.0.0 は除く)
 * @param value: string
 * @return boolean
 */
export const isReceivableAddress = (value: string): boolean => {
    const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u.exec(value.trim());
    if (match === null) {
        return false;
    }
    const octets = match.slice(1).map(Number);
    if (octets.some(octet => octet > 255) === true) {
        return false;
    }

    // 0.0.0.0 は待受先として使えない (ワイルドカードは広告できないため)
    return octets.some(octet => octet !== 0) === true;
};

/**
 * ダビング受信の開始入力を検証して送信用の値にする。サーバが受けるのは待受アドレスだけで、
 * ポート・宛先の名前・受け入れる録画機はサーバの設定と登録済み機器から決まる
 * @param input: { address: string }
 * @return { body: apid.TransferReceiveStartOption | null; error: string | null }
 */
export const buildReceiveStartBody = (input: {
    address: string;
}): { body: apid.TransferReceiveStartOption | null; error: string | null } => {
    if (isReceivableAddress(input.address) === false) {
        return { body: null, error: '待受に使う LAN 側の IPv4 アドレスを入力してください (0.0.0.0 は使えません)' };
    }

    return { body: { interface: input.address.trim() }, error: null };
};

/**
 * ダビング受信の状態を 1 行の説明にする
 * @param status: apid.TransferReceiveStatus
 * @return string
 */
export const describeReceiveStatus = (status: apid.TransferReceiveStatus): string => {
    return `待受 ${status.interface}:${status.port} ・ 登録済みの録画機 ${status.allowedSourceCount} 台から受け入れ中`;
};
