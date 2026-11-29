import { inject, injectable } from 'inversify';
import * as apid from '../../../../api';
import IConfiguration from '../../IConfiguration';
import IDlnaDB from '../../db/IDlnaDB';
import IIPCClient from '../../ipc/IIPCClient';
import IDlnaApiModel from './IDlnaApiModel';

@injectable()
export default class DlnaApiModel implements IDlnaApiModel {
    constructor(
        @inject('IConfiguration') private config: IConfiguration,
        @inject('IDlnaDB') private db: IDlnaDB,
        @inject('IIPCClient') private ipc: IIPCClient,
    ) {}

    public async getStatus(): Promise<apid.DlnaStatus> {
        return await this.ipc.dlna.getStatus();
    }
    private enabled(): void {
        if (this.config.getConfig().dlna?.enabled !== true) throw new Error('DlnaDisabled');
    }
    public async devices(): Promise<apid.DlnaDevice[]> {
        this.enabled();
        return (await this.db.findDevices()).map(device => ({
            ...device,
            capabilities: JSON.parse(device.capabilities),
        }));
    }
    public async items(deviceId: number, parentId: string, offset: number, limit: number): Promise<apid.DlnaItemPage> {
        this.enabled();
        if ((await this.db.findDeviceById(deviceId)) === null) throw new Error('DlnaDeviceNotFound');
        const page = await this.db.findItemPage(deviceId, parentId, offset, limit);
        return {
            ...page,
            items: page.items.map(item => ({
                ...item,
                metadata: JSON.parse(item.metadata),
                protection: item.protection === null ? null : JSON.parse(item.protection),
                resources: JSON.parse(item.resources),
            })),
        };
    }
    public async discover(): Promise<apid.DlnaDiscoverResult> {
        this.enabled();
        return await this.ipc.dlna.discoverNow();
    }
    public async sync(deviceId: number): Promise<apid.DlnaSyncResult> {
        this.enabled();
        if ((await this.db.findDeviceById(deviceId)) === null) throw new Error('DlnaDeviceNotFound');
        return await this.ipc.dlna.syncDevice(deviceId);
    }
}
