import { inject, injectable } from 'inversify';
import type * as apid from '../../../../../api';
import IRepositoryModel from '../IRepositoryModel';
import ITransferApiModel from './ITransferApiModel';
import { TransferJobQuery } from './TransferTypes';

/**
 * 転送ジョブの API の呼び出し。パスは api.yml (サーバのルート) と一致させる。
 */
@injectable()
export default class TransferApiModel implements ITransferApiModel {
    constructor(@inject('IRepositoryModel') private repository: IRepositoryModel) {}

    public async list(query: TransferJobQuery): Promise<apid.TransferJobPage> {
        const params: { offset: number; limit: number; state?: string[] } = { offset: query.offset, limit: query.limit };
        if (query.states !== null && query.states.length > 0) {
            params.state = query.states;
        }

        // 配列は state=A&state=B の形で送る。axios 既定の state[]=A は受け側で別の名前になり絞り込みが外れる
        return (await this.repository.get('/transfers', { params, paramsSerializer: { indexes: null } })).data;
    }

    public async get(id: number): Promise<apid.TransferJobDetail> {
        return (await this.repository.get(`/transfers/${id}`)).data;
    }

    public async preview(input: apid.TransferPreviewOption): Promise<apid.TransferPreviewResult> {
        return (await this.repository.post('/transfers/preview', input)).data;
    }

    public async create(input: apid.TransferCreateOption): Promise<apid.TransferJob[]> {
        return (await this.repository.post('/transfers', input)).data;
    }

    public async cancel(id: number): Promise<apid.TransferJob> {
        return (await this.repository.post(`/transfers/${id}/cancel`)).data;
    }

    public async resume(id: number): Promise<apid.TransferJob> {
        return (await this.repository.post(`/transfers/${id}/resume`)).data;
    }

    public async retry(id: number): Promise<apid.TransferJob> {
        return (await this.repository.post(`/transfers/${id}/retry`)).data;
    }

    public async resolve(id: number, action: apid.TransferResolveOption['action']): Promise<apid.TransferJob> {
        const body: apid.TransferResolveOption = { action };

        return (await this.repository.post(`/transfers/${id}/resolve`, body)).data;
    }

    public async startReceive(input: apid.TransferReceiveStartOption): Promise<apid.TransferReceiveStatus> {
        return (await this.repository.post('/transfers/receive/start', input)).data;
    }

    public async stopReceive(): Promise<{ stopped: boolean }> {
        return (await this.repository.post('/transfers/receive/stop')).data;
    }

    public async getReceiveStatus(): Promise<apid.TransferReceiveStatus | null> {
        return (await this.repository.get('/transfers/receive/status')).data;
    }
}
