import { inject, injectable } from 'inversify';
import type * as apid from '../../../../../api';
import IRepositoryModel from '../IRepositoryModel';
import IEdcbApiModel from './IEdcbApiModel';

/**
 * EDCB 連携の API の呼び出し。パスは api.yml (サーバのルート) と一致させる。
 */
@injectable()
export default class EdcbApiModel implements IEdcbApiModel {
    constructor(@inject('IRepositoryModel') private repository: IRepositoryModel) {}

    public async getStatus(): Promise<apid.EdcbStatus> {
        return (await this.repository.get('/edcb/status')).data;
    }

    public async getReserves(): Promise<apid.EdcbReserves> {
        return (await this.repository.get('/edcb/reserves')).data;
    }

    public async importReserves(ids: number[]): Promise<apid.EdcbReserveImportResult> {
        const body: apid.EdcbReserveImportOption = { ids };

        return (await this.repository.post('/edcb/reserves/import', body)).data;
    }

    public async getDrops(): Promise<apid.EdcbDrops> {
        return (await this.repository.get('/edcb/drops')).data;
    }

    public async syncDrops(): Promise<apid.EdcbDropSyncResult> {
        return (await this.repository.post('/edcb/drops/sync')).data;
    }

    public async getControlResults(option: { filter?: 'all' | 'problem' | 'error'; limit?: number; offset?: number } = {}): Promise<apid.EdcbRecResults> {
        return (await this.repository.get('/edcb/control/results', { params: option })).data;
    }

    public async getControlResult(id: number): Promise<apid.EdcbRecResultDetail> {
        return (await this.repository.get(`/edcb/control/results/${id}`)).data;
    }

    public async getControlAutoAdds(): Promise<apid.EdcbAutoAdds> {
        return (await this.repository.get('/edcb/control/autoadds')).data;
    }

    public async getControlEpgDiff(option: { hours?: number; channelId?: number } = {}): Promise<apid.EdcbEpgDiff> {
        return (await this.repository.get('/edcb/control/epg-diff', { params: option, timeout: 120000 })).data;
    }

    public async previewControlAutoAddMatches(option: apid.EdcbAutoAddPreviewOption): Promise<apid.EdcbAutoAddMatches> {
        return (await this.repository.post('/edcb/control/autoadd-preview', option, { timeout: 60000 })).data;
    }

    public async previewControlRuleCopy(direction: apid.EdcbRuleCopyDirection, id: number): Promise<apid.EdcbRuleCopyPreview> {
        return (await this.repository.get('/edcb/control/rule-copy', { params: { direction, id } })).data;
    }

    public async copyControlRule(option: apid.EdcbRuleCopyOption): Promise<apid.EdcbRuleCopyResult> {
        return (await this.repository.post('/edcb/control/rule-copy', option)).data;
    }

    public async chgControlAutoAdd(id: number, option: apid.EdcbAutoAddChgOption): Promise<void> {
        await this.repository.put(`/edcb/control/autoadds/${id}`, option);
    }

    public async delControlAutoAdd(id: number): Promise<void> {
        await this.repository.delete(`/edcb/control/autoadds/${id}`);
    }

    public async chgControlResult(id: number, option: apid.EdcbRecResultChgOption): Promise<void> {
        await this.repository.put(`/edcb/control/results/${id}`, option);
    }

    public async delControlResult(id: number): Promise<void> {
        await this.repository.delete(`/edcb/control/results/${id}`);
    }

    public async requestControlEpgCap(): Promise<void> {
        await this.repository.post('/edcb/control/epgcap');
    }

    public async takeoverControlReserve(option: apid.EdcbTakeoverOption): Promise<apid.EdcbTakeoverResult> {
        return (await this.repository.post('/edcb/control/takeover', option)).data;
    }

    public async getControlTunerTimeline(hours?: number): Promise<apid.EdcbTunerTimeline> {
        return (await this.repository.get('/edcb/control/tuners', { params: typeof hours === 'undefined' ? {} : { hours } })).data;
    }

    public async getControlActivity(): Promise<apid.EdcbActivity> {
        return (await this.repository.get('/edcb/control/activity')).data;
    }

    public async getControlReserves(): Promise<apid.EdcbControlReserves> {
        return (await this.repository.get('/edcb/control/reserves')).data;
    }

    public async addControlReserve(option: apid.EdcbControlReserveAddOption): Promise<apid.EdcbControlReserveAddResult> {
        return (await this.repository.post('/edcb/control/reserves', option)).data;
    }

    public async chgControlReserve(reserveId: number, option: apid.EdcbControlReserveChgOption): Promise<void> {
        await this.repository.put(`/edcb/control/reserves/${reserveId}`, option);
    }

    public async delControlReserve(reserveId: number): Promise<void> {
        await this.repository.delete(`/edcb/control/reserves/${reserveId}`);
    }
}
