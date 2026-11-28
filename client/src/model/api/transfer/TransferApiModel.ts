import { inject, injectable } from 'inversify';
import IRepositoryModel from '../IRepositoryModel';
import ITransferApiModel from './ITransferApiModel';
import {
    TransferCreateBody,
    TransferJob,
    TransferJobDetail,
    TransferJobPage,
    TransferJobQuery,
    TransferPreview,
    TransferReceiveBody,
    TransferRequestBody,
} from './TransferTypes';

@injectable()
export default class TransferApiModel implements ITransferApiModel {
    constructor(@inject('IRepositoryModel') private repository: IRepositoryModel) {}

    public async list(query: TransferJobQuery): Promise<TransferJobPage> {
        const params: Record<string, string | number> = { offset: query.offset, limit: query.limit };
        if (query.state !== null && query.state !== '') {
            params.state = query.state;
        }

        return (await this.repository.get('/transfers', { params })).data;
    }

    public async get(id: number): Promise<TransferJobDetail> {
        return (await this.repository.get(`/transfers/${id}`)).data;
    }

    public async preview(input: TransferRequestBody): Promise<TransferPreview> {
        return (await this.repository.post('/transfers/preview', input)).data;
    }

    public async create(input: TransferCreateBody): Promise<TransferJob[]> {
        return (await this.repository.post('/transfers', input)).data;
    }

    public async cancel(id: number): Promise<void> {
        await this.repository.post(`/transfers/${id}/cancel`);
    }

    public async retry(id: number): Promise<void> {
        await this.repository.post(`/transfers/${id}/retry`);
    }

    public async resolve(id: number): Promise<void> {
        await this.repository.post(`/transfers/${id}/resolve`);
    }

    public async startReceive(input: TransferReceiveBody): Promise<void> {
        await this.repository.post('/transfers/receive', input);
    }

    public async stopReceive(): Promise<void> {
        await this.repository.delete('/transfers/receive');
    }
}
