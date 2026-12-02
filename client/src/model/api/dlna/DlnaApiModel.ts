import { inject, injectable } from 'inversify';
import type * as apid from '../../../../../api';
import { parseDlnaItem } from '../../../util/DlnaItemUtil';
import IRepositoryModel from '../IRepositoryModel';
import IDlnaApiModel from './IDlnaApiModel';
import { DlnaItemPageView, DlnaPlaybackAvailability } from './DlnaTypes';

@injectable()
export default class DlnaApiModel implements IDlnaApiModel {
    constructor(@inject('IRepositoryModel') private repository: IRepositoryModel) {}

    public async getStatus(): Promise<apid.DlnaStatus> {
        return (await this.repository.get('/dlna/status')).data;
    }

    public async getDevices(): Promise<apid.DlnaDevice[]> {
        return (await this.repository.get('/dlna/devices')).data;
    }

    public async getItems(deviceId: number, parentId: string, offset: number, limit: number): Promise<DlnaItemPageView> {
        const page: apid.DlnaItemPage = (
            await this.repository.get(`/dlna/devices/${deviceId}/items`, { params: { parentId, offset, limit } })
        ).data;

        return { total: page.total, items: page.items.map(parseDlnaItem) };
    }

    public async getPlaybackAvailability(deviceId: number, itemId: number): Promise<DlnaPlaybackAvailability> {
        return (await this.repository.get(`/dlna/devices/${deviceId}/items/${itemId}/playback`)).data;
    }

    public async discover(): Promise<apid.DlnaDiscoverResult> {
        return (await this.repository.post('/dlna/discover')).data;
    }

    public async registerDevice(location: string): Promise<apid.DlnaRegisterDeviceResult> {
        return (await this.repository.post('/dlna/devices', { location })).data;
    }

    public async sync(deviceId: number): Promise<apid.DlnaSyncResult> {
        return (await this.repository.post(`/dlna/devices/${deviceId}/sync`)).data;
    }
}
