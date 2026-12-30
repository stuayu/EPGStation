import { inject, injectable } from 'inversify';
import type * as apid from '../../../../../api';
import IRepositoryModel from '../IRepositoryModel';
import IDownloadShareApiModel from './IDownloadShareApiModel';

@injectable()
export default class DownloadShareApiModel implements IDownloadShareApiModel {
    constructor(@inject('IRepositoryModel') private readonly repository: IRepositoryModel) {}
    async list(limit = 100, offset = 0): Promise<apid.DownloadShareList> {
        return (await this.repository.get('/download/admin', { params: { limit, offset } })).data;
    }
    async audit(limit = 100, offset = 0, shareId?: string): Promise<apid.DownloadShareAuditList> {
        return (await this.repository.get('/download/admin/audit', { params: { limit, offset, shareId } })).data;
    }
    async issue(options: apid.DownloadShareIssueOptions): Promise<apid.DownloadShareIssued> {
        return (await this.repository.post('/download/admin', options, { headers: { 'X-EPGStation-Share-Action': '1' } })).data;
    }
    async action(action: Parameters<IDownloadShareApiModel['action']>[0]): Promise<apid.DownloadShareActionResult> {
        return (await this.repository.post('/download/admin/' + action, {}, { headers: { 'X-EPGStation-Share-Action': '1' } })).data;
    }
}
