import { inject, injectable } from 'inversify';
import * as apid from '../../../../api';
import IConfiguration from '../../IConfiguration';
import { DlnaPlaybackAvailability, DlnaPlaybackResource } from '../../dlna/sync/IDlnaSyncModel';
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
    public async getPlaybackResource(
        deviceId: number,
        itemId: number,
        resourceIndex: number,
    ): Promise<DlnaPlaybackResource> {
        this.enabled();
        return await this.ipc.dlna.getPlaybackResource(deviceId, itemId, resourceIndex);
    }
    /**
     * 録画の再生可否と再生候補の版を返す。機器・録画が無ければ DlnaDeviceNotFound / DlnaItemNotFound。
     * @param deviceId: number
     * @param itemId: number
     * @return Promise<DlnaPlaybackAvailability>
     */
    public async getPlaybackAvailability(deviceId: number, itemId: number): Promise<DlnaPlaybackAvailability> {
        this.enabled();
        if ((await this.db.findDeviceById(deviceId)) === null) throw new Error('DlnaDeviceNotFound');
        const result = await this.ipc.dlna.getPlaybackAvailability(deviceId, itemId);
        if (result === null) throw new Error('DlnaItemNotFound');
        return result;
    }
    public async discover(): Promise<apid.DlnaDiscoverResult> {
        this.enabled();
        return await this.ipc.dlna.discoverNow();
    }
    public async registerDevice(location: string): Promise<apid.DlnaRegisterDeviceResult> {
        this.enabled();
        const registered = await this.ipc.dlna.registerDevice(location);
        const device = await this.db.findDeviceById(registered.deviceId);
        if (device === null) throw new Error('DlnaDeviceNotFound');

        return { device: { ...device, capabilities: JSON.parse(device.capabilities) }, created: registered.created };
    }
    public async sync(deviceId: number): Promise<apid.DlnaSyncResult> {
        this.enabled();
        if ((await this.db.findDeviceById(deviceId)) === null) throw new Error('DlnaDeviceNotFound');
        return await this.ipc.dlna.syncDevice(deviceId);
    }
}
