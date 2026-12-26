import * as apid from '../../../../../api';
import IStreamBaseModel, { LiveStreamInfo, RecordedStreamInfo } from '../base/IStreamBaseModel';

export interface StreamInfoWithStreamId {
    streamId: apid.StreamId;
    info: LiveStreamInfo | RecordedStreamInfo;
}

export interface PlaybackStreamContext {
    playbackSessionId: string;
    generation: number;
}
export type StreamStopReason = 'client-close' | 'keep-timeout' | 'encoder-exit' | 'upstream-end' | 'manual';

export default interface IStreamManageModel {
    start(stream: IStreamBaseModel<any>, session?: PlaybackStreamContext): Promise<apid.StreamId>;
    stop(
        streamId: apid.StreamId,
        isForce?: boolean,
        reason?: StreamStopReason,
        expected?: IStreamBaseModel<any>,
    ): Promise<void>;
    stopAll(includeScoped?: boolean): Promise<void>;
    keep(streamId: apid.StreamId, expected?: IStreamBaseModel<any>): void;
    getStreamInfo(streamId: apid.StreamId): LiveStreamInfo | RecordedStreamInfo;
    getStreamInfos(includeScoped?: boolean): StreamInfoWithStreamId[];
}
