import * as apid from '../../../../../api';

export default interface IChannelsApiModel {
    getChannels(): Promise<apid.ChannelItem[]>;
    getLiveAudioTrackInfo(channelId: apid.ChannelId, signal?: AbortSignal): Promise<apid.VideoAudioTracks>;
    getLiveAudioTracks(channelId: apid.ChannelId, signal?: AbortSignal): Promise<apid.VideoAudioTrack[]>;
}
