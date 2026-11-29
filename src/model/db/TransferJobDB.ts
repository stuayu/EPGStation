import { inject, injectable } from 'inversify';
import { In } from 'typeorm';
import MediaTransferEvent from '../../db/entities/MediaTransferEvent';
import MediaTransferJob from '../../db/entities/MediaTransferJob';
import { TransferError, TransferState, UNFINISHED_TRANSFER_STATES } from '../transfer/TransferTypes';
import IDBOperator from './IDBOperator';
import ITransferJobDB, { TransferJobPage, TransferJobPageOption } from './ITransferJobDB';

@injectable()
export default class TransferJobDB implements ITransferJobDB {
    constructor(@inject('IDBOperator') private readonly op: IDBOperator) {}

    public async findById(id: number): Promise<MediaTransferJob | null> {
        const c = await this.op.getConnection();

        return await c.getRepository(MediaTransferJob).findOne({ where: { id } });
    }

    public async findPage(option: TransferJobPageOption): Promise<TransferJobPage> {
        const c = await this.op.getConnection();
        const repo = c.getRepository(MediaTransferJob);
        const where = option.states !== undefined && option.states.length > 0 ? { state: In(option.states) } : {};
        const [items, total] = await repo.findAndCount({
            where,
            order: { id: 'DESC' },
            skip: option.offset,
            take: option.limit,
        });

        return { total, items };
    }

    public async findByStates(states: TransferState[]): Promise<MediaTransferJob[]> {
        if (states.length === 0) return [];
        const c = await this.op.getConnection();

        return await c.getRepository(MediaTransferJob).find({
            where: { state: In(states) },
            order: { createdAt: 'ASC', id: 'ASC' },
        });
    }

    public async findUnfinishedByObject(deviceId: number, objectId: string): Promise<MediaTransferJob | null> {
        const c = await this.op.getConnection();

        return await c.getRepository(MediaTransferJob).findOne({
            where: { deviceId, objectId, state: In(UNFINISHED_TRANSFER_STATES as TransferState[]) },
            order: { id: 'DESC' },
        });
    }

    public async insertJobIfNoUnfinished(
        job: MediaTransferJob,
        event: { state: TransferState; message: string | null; at: number },
    ): Promise<MediaTransferJob> {
        const c = await this.op.getConnection();

        return await c.transaction(async manager => {
            if (job.deviceId !== null && job.objectId !== null) {
                // 検査と挿入を同じトランザクションで行い、同時の二重 Move 依頼を 1 件に絞る
                const existing = await manager.getRepository(MediaTransferJob).findOne({
                    where: {
                        deviceId: job.deviceId,
                        objectId: job.objectId,
                        state: In(UNFINISHED_TRANSFER_STATES as TransferState[]),
                    },
                });
                if (existing !== null) {
                    throw new TransferError('ALREADY_UNFINISHED', 409, `unfinished transfer exists: ${existing.id}`);
                }
            }

            const saved = await manager.getRepository(MediaTransferJob).save(job);
            await manager.getRepository(MediaTransferEvent).save(
                Object.assign(new MediaTransferEvent(), {
                    jobId: saved.id,
                    at: event.at,
                    state: event.state,
                    message: event.message,
                }),
            );

            return saved;
        });
    }

    public async saveJob(job: MediaTransferJob): Promise<MediaTransferJob> {
        const c = await this.op.getConnection();

        return await c.getRepository(MediaTransferJob).save(job);
    }

    public async updateJob(id: number, values: Partial<MediaTransferJob>): Promise<void> {
        const c = await this.op.getConnection();
        await c.getRepository(MediaTransferJob).update({ id }, values);
    }

    public async addEvent(
        jobId: number,
        event: { state: TransferState; message: string | null; at: number },
    ): Promise<void> {
        const c = await this.op.getConnection();
        await c.getRepository(MediaTransferEvent).insert({
            jobId,
            at: event.at,
            state: event.state,
            message: event.message,
        });
    }

    public async findEvents(jobId: number): Promise<MediaTransferEvent[]> {
        const c = await this.op.getConnection();

        return await c.getRepository(MediaTransferEvent).find({ where: { jobId }, order: { id: 'ASC' } });
    }
}
