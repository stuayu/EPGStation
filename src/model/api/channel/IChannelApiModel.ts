import * as apid from '../../../../api';

export namespace IChannelApiModelError {
    export const NOT_FOUND = 'notfound';
}

export type ChannelLogoPreference = 'received' | 'bundled';

export default interface IChannelApiModel {
    getChannels(channelId: apid.ChannelId): Promise<apid.ChannelItem[]>;
    getLogo(channelId: apid.ChannelId, prefer?: ChannelLogoPreference): Promise<Buffer>;
}
