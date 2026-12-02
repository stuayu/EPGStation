import { DlnaPlaybackAvailability, DlnaPlaybackResource } from '../../dlna/sync/IDlnaSyncModel';
import * as apid from '../../../../api';

export default interface IDlnaApiModel {
    getStatus(): Promise<apid.DlnaStatus>;
    devices(): Promise<apid.DlnaDevice[]>;
    items(deviceId: number, parentId: string, offset: number, limit: number): Promise<apid.DlnaItemPage>;
    getPlaybackResource(deviceId: number, itemId: number, resourceIndex: number): Promise<DlnaPlaybackResource>;
    getPlaybackAvailability(deviceId: number, itemId: number): Promise<DlnaPlaybackAvailability>;
    discover(): Promise<apid.DlnaDiscoverResult>;
    sync(deviceId: number): Promise<apid.DlnaSyncResult>;
    registerDevice(location: string): Promise<apid.DlnaRegisterDeviceResult>;
}
