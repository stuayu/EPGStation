import { inject, injectable } from 'inversify';
import { LessThan } from 'typeorm';
import DownloadShareAudit from '../../db/entities/DownloadShareAudit';
import IDBOperator from '../db/IDBOperator';

export type ShareAuditEvent =
    | 'issued'
    | 'GET'
    | 'HEAD'
    | 'autoRevoked'
    | 'revoked'
    | 'revoke'
    | 'revokeAll'
    | 'revokeRecorded'
    | 'stop'
    | 'resume';
export type ShareAuditInput = {
    event: ShareAuditEvent;
    shareId?: string;
    recordedId?: number;
    actorId?: number;
    ipGroup?: string;
    reason?: string;
    status?: number;
    bytes?: number;
};

@injectable()
export default class DownloadShareAuditLog {
    private lastPruned = 0;
    private pruning: Promise<void> | null = null;
    static readonly RETENTION_MS = 30 * 86400000;
    static readonly MAX_ROWS = 100000;

    constructor(@inject('IDBOperator') private readonly op: IDBOperator) {}

    private async repo() {
        return (await this.op.getConnection()).getRepository(DownloadShareAudit);
    }

    // Explicit field allowlist: no request URL, cookies, token, raw headers or errors.
    async append(input: ShareAuditInput, now = Date.now()): Promise<void> {
        const repo = await this.repo();
        await repo.insert({
            occurredAt: now,
            event: input.event,
            shareId: input.shareId ?? null,
            recordedId: input.recordedId ?? null,
            actorId: input.actorId ?? null,
            ipGroup: input.ipGroup ?? null,
            reason: input.reason ?? null,
            status: input.status ?? null,
            bytes: input.bytes ?? 0,
        });
        await this.maintain(now);
    }

    async list(limit: number, offset: number, now = Date.now(), shareId?: string): Promise<DownloadShareAudit[]> {
        if (
            !Number.isSafeInteger(limit) ||
            limit < 1 ||
            limit > 100 ||
            !Number.isSafeInteger(offset) ||
            offset < 0 ||
            offset > DownloadShareAuditLog.MAX_ROWS
        ) {
            throw new Error('InvalidDownloadShareAuditPagination');
        }
        await this.maintain(now);
        const repo = await this.repo();
        // Even if the scheduled prune is not due, never expose records outside the retention window.
        const query = repo
            .createQueryBuilder('audit')
            .where('audit.occurredAt > :cutoff', { cutoff: now - DownloadShareAuditLog.RETENTION_MS });
        if (shareId) query.andWhere('audit.shareId = :shareId', { shareId });
        return query
            .orderBy('audit.occurredAt', 'DESC')
            .addOrderBy('audit.id', 'DESC')
            .skip(offset)
            .take(limit)
            .getMany();
    }

    async maintain(now = Date.now()): Promise<void> {
        if (this.pruning !== null) return this.pruning;
        if (this.lastPruned !== 0 && now - this.lastPruned < 60000) return;
        this.pruning = this.prune(now)
            .then(() => {
                this.lastPruned = now;
            })
            .finally(() => {
                this.pruning = null;
            });
        return this.pruning;
    }

    async prune(now: number): Promise<void> {
        const repo = await this.repo();
        await repo.delete({ occurredAt: LessThan(now - DownloadShareAuditLog.RETENTION_MS) });
        const overflow = await repo.find({
            select: { id: true, occurredAt: true },
            order: { occurredAt: 'DESC', id: 'DESC' },
            skip: DownloadShareAuditLog.MAX_ROWS,
            take: 1,
        });
        if (overflow.length > 0) {
            await repo
                .createQueryBuilder()
                .delete()
                .where('occurredAt < :time', { time: overflow[0].occurredAt })
                .orWhere('(occurredAt = :time AND id <= :id)', { time: overflow[0].occurredAt, id: overflow[0].id })
                .execute();
        }
    }
}
