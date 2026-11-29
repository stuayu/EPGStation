import { TERMINAL_TRANSFER_STATES, TransferError, TransferState, UNFINISHED_TRANSFER_STATES } from './TransferTypes';

/**
 * 転送ジョブの状態遷移表。純粋関数だけを置く (I/O を持たない)。
 * 表に無い遷移は TransferError('INVALID_TRANSITION') で拒否する。
 * QUEUED → QUEUED のような「同じ状態」への遷移は呼び出し側で行わない。
 */
const TRANSITIONS: Readonly<Record<TransferState, readonly TransferState[]>> = {
    QUEUED: ['PREPARING', 'CANCELLED', 'FAILED'],
    PREPARING: ['TRANSFERRING', 'QUEUED', 'FAILED', 'CANCELLED'],
    TRANSFERRING: ['FINALIZING', 'VERIFYING', 'FAILED', 'CANCELLED', 'RECOVERY_REQUIRED'],
    FINALIZING: ['VERIFYING', 'COMPLETED', 'FAILED', 'RECOVERY_REQUIRED'],
    VERIFYING: ['COMPLETED', 'FAILED', 'RECOVERY_REQUIRED'],
    COMPLETED: [],
    // 取り込みだけ失敗した (ファイルは残っている) 場合の再登録と、retry の新しい試行
    FAILED: ['QUEUED', 'VERIFYING'],
    CANCELLED: ['QUEUED', 'RECOVERY_REQUIRED'],
    // 手動解決: 取り込み直す (VERIFYING) か、完了または失敗として閉じる
    RECOVERY_REQUIRED: ['VERIFYING', 'COMPLETED', 'FAILED'],
};

/**
 * 遷移が許されているかを返す
 * @param from: TransferState 現在の状態
 * @param to: TransferState 次の状態
 * @return boolean
 */
export const canTransitTransfer = (from: TransferState, to: TransferState): boolean => {
    return TRANSITIONS[from].includes(to);
};

/**
 * 遷移を検証する。許されない遷移は例外にする
 * @param from: TransferState
 * @param to: TransferState
 */
export const assertTransferTransition = (from: TransferState, to: TransferState): void => {
    if (canTransitTransfer(from, to) === false) {
        throw new TransferError('INVALID_TRANSITION', 409, `invalid transfer transition: ${from} -> ${to}`);
    }
};

/**
 * 未完了 (二重作成を防ぐ対象) の状態か
 * @param state: TransferState
 * @return boolean
 */
export const isUnfinishedTransferState = (state: TransferState): boolean => {
    return UNFINISHED_TRANSFER_STATES.includes(state);
};

/**
 * 終了状態 (COMPLETED / FAILED / CANCELLED) か
 * @param state: TransferState
 * @return boolean
 */
export const isTerminalTransferState = (state: TransferState): boolean => {
    return TERMINAL_TRANSFER_STATES.includes(state);
};
