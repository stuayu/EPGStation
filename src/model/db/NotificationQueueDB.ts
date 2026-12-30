import { inject, injectable } from 'inversify';
import { In, LessThanOrEqual } from 'typeorm';
import NotificationQueue from '../../db/entities/NotificationQueue';
import IDBOperator from './IDBOperator';
import INotificationQueueDB, { MarkFailedOption, NewNotificationQueueItem } from './INotificationQueueDB';

@injectable()
export default class NotificationQueueDB implements INotificationQueueDB {
    constructor(@inject('IDBOperator') private readonly op: IDBOperator) {}

    public async enqueue(value: NewNotificationQueueItem): Promise<NotificationQueue> {
        const c = await this.op.getConnection();
        const repo = c.getRepository(NotificationQueue);
        return await repo.save(
            repo.create({
                targetName: value.targetName,
                eventType: value.eventType,
                payload: value.payload,
                status: 'pending',
                attempts: 0,
                nextAttemptAt: value.nextAttemptAt,
                lastError: null,
                createdAt: value.now,
                updatedAt: value.now,
            }),
        );
    }

    public async findDue(now: number, limit: number): Promise<NotificationQueue[]> {
        const c = await this.op.getConnection();
        return await c.getRepository(NotificationQueue).find({
            where: { status: In(['pending', 'pending-share-v1']), nextAttemptAt: LessThanOrEqual(now) },
            order: { nextAttemptAt: 'ASC' },
            take: limit,
        });
    }

    /** Only one Service owns a retry for an auto-revocation event. Normal notification types retain their existing policy. */
    public async claimShareRetry(row: NotificationQueue, now: number): Promise<boolean> {
        if (
            row.eventType !== 'downloadShare.autoRevoked' ||
            (row.status !== 'pending' && row.status !== 'pending-share-v1') ||
            !Number.isSafeInteger(now) ||
            Number(row.nextAttemptAt) > now
        )
            return false;
        const repo = (await this.op.getConnection()).getRepository(NotificationQueue);
        const updated = await repo.update(
            {
                id: row.id,
                eventType: 'downloadShare.autoRevoked',
                status: row.status,
                attempts: row.attempts,
                nextAttemptAt: row.nextAttemptAt,
            },
            { status: 'sending-share', updatedAt: now },
        );
        return updated.affected === 1;
    }

    public async hasShareClaim(id: number, attempt: number): Promise<boolean> {
        const c = await this.op.getConnection();
        return c
            .getRepository(NotificationQueue)
            .existsBy({ id, eventType: 'downloadShare.autoRevoked', status: 'sending-share', attempts: attempt });
    }

    public async cancelPendingShareNotices(now: number): Promise<void> {
        const c = await this.op.getConnection();
        await c
            .getRepository(NotificationQueue)
            .update(
                { eventType: 'downloadShare.autoRevoked', status: In(['pending', 'pending-share-v1']) },
                { status: 'failed', lastError: 'DownloadShareNotificationDisabled', updatedAt: now },
            );
    }

    /** Cannot know if an interrupted webhook was received. Surface it in the failure history rather than silently re-send it. */
    public async retireUncertainShareRetries(now: number): Promise<void> {
        const repo = (await this.op.getConnection()).getRepository(NotificationQueue);
        await repo.update(
            {
                eventType: 'downloadShare.autoRevoked',
                status: 'sending-share',
                updatedAt: LessThanOrEqual(now - 3600000),
            },
            { status: 'failed', updatedAt: now, lastError: 'DownloadShareDeliveryUnconfirmed' },
        );
    }

    public async markSent(id: number, now: number, claimedAttempt?: number): Promise<boolean> {
        const c = await this.op.getConnection();
        const result = await c
            .getRepository(NotificationQueue)
            .update(
                claimedAttempt === undefined
                    ? { id }
                    : { id, eventType: 'downloadShare.autoRevoked', status: 'sending-share', attempts: claimedAttempt },
                { status: 'sent', updatedAt: now },
            );
        return result.affected === 1;
    }

    public async markFailed(id: number, option: MarkFailedOption, claimedAttempt?: number): Promise<boolean> {
        const c = await this.op.getConnection();
        const result = await c
            .getRepository(NotificationQueue)
            .update(
                claimedAttempt === undefined
                    ? { id }
                    : { id, eventType: 'downloadShare.autoRevoked', status: 'sending-share', attempts: claimedAttempt },
                {
                    status: option.terminal ? 'failed' : 'pending',
                    attempts: option.attempts,
                    nextAttemptAt: option.nextAttemptAt,
                    lastError: option.lastError,
                    updatedAt: option.nextAttemptAt,
                },
            );
        return result.affected === 1;
    }

    public async listFailed(limit = 50): Promise<NotificationQueue[]> {
        const c = await this.op.getConnection();
        return await c.getRepository(NotificationQueue).find({
            where: { status: 'failed' },
            order: { updatedAt: 'DESC' },
            take: limit,
        });
    }
}
