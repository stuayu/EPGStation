import * as apid from '../../../../../../api';
import IRecordedStreamingVideoState from './IRecordedStreamingVideoState';

export default interface IRecordedHLSStreamingVideoState extends IRecordedStreamingVideoState {
    start(
        videoFileId: apid.VideoFileId,
        playPosition: number,
        mode: number,
        audioTrack?: apid.AudioTrackSpecifier,
        profile?: string,
    ): Promise<void>;
    stop(): Promise<void>;
    /** サーバ側で配信が消えたときの通知先を設定する */
    setOnStreamLost(listener: () => void): void;
    getStreamId(): apid.StreamId | null;
    isEnabled(signal?: AbortSignal): Promise<boolean>;
}
