import internal from 'stream';
import * as apid from '../../../../../api';
import IPlaybackSessionManageModel from '../../playback/IPlaybackSessionManageModel';
import { PlaybackStreamContext, StreamStopReason } from '../manager/IStreamManageModel';

/**
 * ストリーム情報ベース
 */
export interface BaseStreamInfo {
    type: apid.StreamType;
    mode: number;
    isEnable: boolean;
}

/**
 * ライブストリーム情報
 */
export interface LiveStreamInfo extends BaseStreamInfo {
    type: 'LiveStream' | 'LiveHLS';
    channelId: apid.ChannelId;
    // 配信中の映像の放送時刻 (TDT / TOT)。まだ受信していない場合は undefined
    broadcastTime?: { time: number; receivedAt: number };
}

/**
 * 録画ファイルストリーム情報
 */
export interface RecordedStreamInfo extends BaseStreamInfo {
    type: 'RecordedStream' | 'RecordedHLS';
    videoFileId: apid.VideoFileId;
}

export default interface IStreamBaseModel<T> {
    /** Scoped streams cannot be controlled by a reusable legacy numeric ID alone. */
    readonly scopedControl?: true;
    setOption(option: T, mode: number): void;
    /** ライブ配信なら視聴中の channelId を返す (上流切替の診断を視聴セッションへ紐付けるため) */
    getLiveChannelId?(): number | null;
    setPlaybackSession?(manager: IPlaybackSessionManageModel, context: PlaybackStreamContext, streamId: number): void;
    getStopReason?(): StreamStopReason;
    start(streamId: apid.StreamId): Promise<void>;
    stop(): Promise<void>;
    getStream(): internal.Readable;
    getInfo(): LiveStreamInfo | RecordedStreamInfo;
    setExitStream(callback: () => void): void;
    keep(): void;
}
