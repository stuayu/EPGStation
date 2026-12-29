import * as apid from '../../../../../api';

export default interface ILiveHLSVideoState {
    start(channelId: apid.ChannelId, mode: number, audioTrack?: apid.AudioTrackSpecifier): Promise<apid.StreamId>;
    invalidatePendingStart(): void;
    stop(): Promise<void>;
    stopCurrentStream(): Promise<void>;
    stopPreviousStream(): Promise<void>;
    getStreamId(): apid.StreamId | null;
    isTimeshiftEnabled(): boolean;
    isEnabled(): Promise<boolean>;
}
