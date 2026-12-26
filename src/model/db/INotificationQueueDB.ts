import NotificationQueue from '../../db/entities/NotificationQueue';
export interface NewNotificationQueueItem {
    targetName: string;
    eventType: string;
    payload: string;
    nextAttemptAt: number;
    now: number;
}
export interface MarkFailedOption {
    attempts: number;
    nextAttemptAt: number;
    lastError: string;
    terminal: boolean;
}
export default interface INotificationQueueDB {
    enqueue(value: NewNotificationQueueItem): Promise<NotificationQueue>;
    findDue(now: number, limit: number): Promise<NotificationQueue[]>;
    cancelPendingShareNotices(now: number): Promise<void>;
    hasShareClaim(id: number, attempt: number): Promise<boolean>;
    claimShareRetry(row: NotificationQueue, now: number): Promise<boolean>;
    retireUncertainShareRetries(now: number): Promise<void>;
    markSent(id: number, now: number, claimedAttempt?: number): Promise<boolean>;
    markFailed(id: number, option: MarkFailedOption, claimedAttempt?: number): Promise<boolean>;
    /**
     * 失敗履歴 (status: 'failed', 最終的にリトライ上限に達したもの) を新しい順に返す。設定画面に表示する
     */
    listFailed(limit?: number): Promise<NotificationQueue[]>;
}
