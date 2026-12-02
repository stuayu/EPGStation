import { inject, injectable } from 'inversify';
import ITransferJobDB from '../../db/ITransferJobDB';
import IIPCClient from '../../ipc/IIPCClient';
import { TransferPreviewOption } from '../../transfer/ITransferJobManageModel';
import { toTransferJobView } from '../../transfer/TransferJobView';
import { TransferError, TransferJobView, TransferState } from '../../transfer/TransferTypes';
import * as apid from '../../../../api';
import ITransferApiModel, { TransferListOption } from './ITransferApiModel';

@injectable()
export default class TransferApiModel implements ITransferApiModel {
    constructor(
        @inject('ITransferJobDB') private readonly db: ITransferJobDB,
        @inject('IIPCClient') private readonly ipc: IIPCClient,
    ) {}

    public async list(option: TransferListOption): Promise<{ total: number; items: TransferJobView[] }> {
        const page = await this.db.findPage({ states: option.states, offset: option.offset, limit: option.limit });

        return { total: page.total, items: page.items.map(toTransferJobView) };
    }

    public async detail(jobId: number): Promise<{ job: TransferJobView; events: apid.TransferEvent[] }> {
        const job = await this.requireJob(jobId);
        const events = await this.db.findEvents(jobId);

        return {
            job: toTransferJobView(job),
            events: events.map(event => ({
                id: event.id,
                jobId: event.jobId,
                at: Number(event.at),
                state: event.state as TransferState,
                message: event.message,
            })),
        };
    }

    public async preview(option: TransferPreviewOption): Promise<unknown> {
        return await this.ipc.transfer.preview(option);
    }

    public async create(option: TransferPreviewOption & { acknowledgeWarnings: boolean }): Promise<TransferJobView[]> {
        const ids = await this.ipc.transfer.create(option);
        const jobs: TransferJobView[] = [];
        for (const id of ids) {
            jobs.push(toTransferJobView(await this.requireJob(id)));
        }

        return jobs;
    }

    public async cancel(jobId: number): Promise<TransferJobView> {
        await this.ipc.transfer.cancel(jobId);

        return toTransferJobView(await this.requireJob(jobId));
    }

    public async retry(jobId: number): Promise<TransferJobView> {
        await this.ipc.transfer.retry(jobId);

        return toTransferJobView(await this.requireJob(jobId));
    }

    public async resume(jobId: number): Promise<TransferJobView> {
        await this.ipc.transfer.resume(jobId);

        return toTransferJobView(await this.requireJob(jobId));
    }

    public async resolve(jobId: number, action: 'complete' | 'fail'): Promise<TransferJobView> {
        await this.ipc.transfer.resolve(jobId, action);

        return toTransferJobView(await this.requireJob(jobId));
    }

    public async startReceive(interfaceAddress: string): Promise<unknown> {
        return await this.ipc.transfer.startReceive(interfaceAddress);
    }

    public async stopReceive(): Promise<{ stopped: boolean }> {
        return await this.ipc.transfer.stopReceive();
    }

    public async receiveStatus(): Promise<unknown> {
        return await this.ipc.transfer.getReceiveStatus();
    }

    private async requireJob(jobId: number) {
        const job = await this.db.findById(jobId);
        if (job === null) throw new TransferError('TRANSFER_NOT_FOUND', 404);

        return job;
    }
}
