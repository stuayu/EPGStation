import { inject, injectable } from 'inversify';
import * as apid from '../../../../../api';
import IRepositoryModel from '../IRepositoryModel';
import IDtcpCredentialApiModel from './IDtcpCredentialApiModel';

@injectable()
export default class DtcpCredentialApiModel implements IDtcpCredentialApiModel {
    constructor(@inject('IRepositoryModel') private repository: IRepositoryModel) {}

    public async list(): Promise<apid.DtcpCredentialItems> { return (await this.repository.get('/dtcp/credentials')).data; }
    public async create(input: apid.CreateDtcpCredentialOption): Promise<void> { await this.repository.post('/dtcp/credentials', input); }
    public async update(id: number, input: apid.UpdateDtcpCredentialOption): Promise<void> { await this.repository.put(`/dtcp/credentials/${id}`, input); }
    public async remove(id: number): Promise<void> { await this.repository.delete(`/dtcp/credentials/${id}`); }
    public async activate(id: number): Promise<void> { await this.repository.post(`/dtcp/credentials/${id}/activate`); }
    public async reveal(id: number, password: string): Promise<apid.DtcpCredentialReveal> {
        // 再認証失敗の 401 はセッション切れではないため、共通のログイン遷移を起こさない。
        const response = await this.repository.post(`/dtcp/credentials/${id}/reveal`, { password }, {
            validateStatus: status => (status >= 200 && status < 300) || status === 401,
        });
        if (response.status === 401) throw new Error('Reauthentication failed');
        return response.data;
    }
}
