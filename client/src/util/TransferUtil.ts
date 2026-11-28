import type { TransferJobStatus, TransferJobView, TransferMode, TransferProgressPayload, TransferReceiveBody } from '../model/api/transfer/TransferTypes';

/**
 * 転送ジョブの表示・進捗計算・操作の可否を決める純粋関数群。I/O を行わない。
 * 状態の意味は doc/next-gen/CONTRACTS.md §6 に従う。
 */

/** 状態の日本語表示 */
export const TRANSFER_STATUS_LABELS: Record<TransferJobStatus, string> = {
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
export const TRANSFER_MODE_LABELS: Record<TransferMode, string> = {
    move: 'Move (取り込み)',
    copy: 'コピー',
    receive: '受信 (ダビング)',
};

/** 進行中として扱う状態 (完了・失敗・取消・要確認は含めない) */
const ACTIVE_STATUSES: readonly TransferJobStatus[] = ['QUEUED', 'PREPARING', 'TRANSFERRING', 'VERIFYING', 'FINALIZING'];

/** 取り消しを受け付ける状態 (最終化前に限る。最終化要求後は finalizeSent で止める) */
const CANCELLABLE_STATUSES: readonly TransferJobStatus[] = ['QUEUED', 'PREPARING', 'TRANSFERRING', 'VERIFYING'];

/**
 * 進行中か
 * @param status: TransferJobStatus
 * @return boolean
 */
export const isActiveTransferStatus = (status: TransferJobStatus): boolean => ACTIVE_STATUSES.includes(status);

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
 * Socket.IO の進捗通知を一覧へ反映する。通知の総量が null なら既存の総量を残す。
 * 元の配列は変えない (新しい配列を返す)
 * @param jobs: TransferJobView[]
 * @param payload: TransferProgressPayload
 * @return MergeProgressResult
 */
export const mergeTransferProgress = (jobs: TransferJobView[], payload: TransferProgressPayload): MergeProgressResult => {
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
 * @param job: { state: TransferJobStatus; finalizeSent: boolean }
 * @return JobActionAvailability
 */
export const getCancelAvailability = (job: { state: TransferJobStatus; finalizeSent: boolean }): JobActionAvailability => {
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
 * @param job: { state: TransferJobStatus; finalizeSent: boolean }
 * @return JobActionAvailability
 */
export const getRetryAvailability = (job: { state: TransferJobStatus; finalizeSent: boolean }): JobActionAvailability => {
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
 * 要確認 (RECOVERY_REQUIRED) の手動解決の可否
 * @param job: { state: TransferJobStatus }
 * @return JobActionAvailability
 */
export const getResolveAvailability = (job: { state: TransferJobStatus }): JobActionAvailability => {
    if (job.state !== 'RECOVERY_REQUIRED') {
        return { available: false, reason: '要確認の状態のジョブだけ手動で解決できます' };
    }

    return { available: true, reason: null };
};

/**
 * 受信の待受アドレス・送信元アドレスとして正しい IPv4 か (0.0.0.0 は除く)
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

    // 0.0.0.0 は待受先として sidecar が拒否する (ワイルドカードは広告できないため)
    return octets.some(octet => octet !== 0) === true;
};

/**
 * 受信の入力を検証して送信用の値にする。問題があれば理由を返す
 * @param input: { address: string; port: string; name: string; sources: string }
 * @return { body: TransferReceiveBody | null; error: string | null }
 */
export const buildReceiveBody = (input: {
    address: string;
    port: string;
    name: string;
    sources: string;
}): { body: TransferReceiveBody | null; error: string | null } => {
    if (isReceivableAddress(input.address) === false) {
        return { body: null, error: '待受に使う LAN 側の IPv4 アドレスを入力してください (0.0.0.0 は使えません)' };
    }

    const port = Number(input.port);
    if (Number.isInteger(port) === false || port < 1 || port > 65535) {
        return { body: null, error: 'ポートは 1〜65535 の整数で入力してください' };
    }

    const name = input.name.trim();
    if (name === '') {
        return { body: null, error: '宛先の名前を入力してください' };
    }

    const sources = input.sources
        .split(/[\s,]+/u)
        .map(source => source.trim())
        .filter(source => source !== '');
    if (sources.length === 0) {
        return { body: null, error: '受け入れる録画機の IPv4 アドレスを 1 つ以上入力してください' };
    }
    if (sources.some(source => isReceivableAddress(source) === false) === true) {
        return { body: null, error: '受け入れる録画機のアドレスに IPv4 として正しくない値があります' };
    }

    return {
        body: { interface: input.address.trim(), port, name, allowedSources: sources },
        error: null,
    };
};
