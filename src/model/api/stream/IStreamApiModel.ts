import internal from 'stream';
import * as apid from '../../../../api';
import IPlayList from '../IPlayList';

export interface StreamResponse {
    streamId: apid.StreamId;
    stream: internal.Readable;
}

export default interface IStreamApiModel {
    startLiveAacStream(option: apid.LiveAudioStreamOption): Promise<StreamResponse>;
    startRecordedAacStream(option: apid.RecordedAudioStreamOption): Promise<StreamResponse>;
    startLiveM2TsStream(option: apid.LiveStreamOption): Promise<StreamResponse>;
    startLiveOriginalMpeg2Stream(option: apid.LiveStreamOption): Promise<StreamResponse>;
    startLiveM2TsLLStream(option: apid.LiveStreamOption): Promise<StreamResponse>;
    startLiveWebmStream(option: apid.LiveStreamOption): Promise<StreamResponse>;
    startMp4Stream(option: apid.LiveStreamOption): Promise<StreamResponse>;
    startLiveHLSStream(option: apid.LiveStreamOption): Promise<apid.StreamId>;
    startRecordedWebMStream(option: apid.RecordedStreamOption): Promise<StreamResponse>;
    startRecordedMp4Stream(option: apid.RecordedStreamOption): Promise<StreamResponse>;
    startRecordedM2TsLLStream(option: apid.RecordedStreamOption): Promise<StreamResponse>;
    startRecordedHLSStream(option: apid.RecordedStreamOption): Promise<apid.StreamId>;
    startRecordedOfflineHLSStream(option: apid.RecordedStreamOption): Promise<StreamResponse>;
    getLiveM2TsStreamM3u8(host: string, isSecure: boolean, option: apid.LiveStreamOption): Promise<IPlayList | null>;
    stop(
        streamId: apid.StreamId,
        isForce?: boolean,
        reason?: 'client-close' | 'keep-timeout' | 'encoder-exit' | 'upstream-end' | 'manual',
    ): Promise<void>;
    stopAll(): Promise<void>;
    keep(streamId: apid.StreamId): void;
    getStreamInfos(isHalfWidth: boolean): Promise<apid.StreamInfo>;
}
