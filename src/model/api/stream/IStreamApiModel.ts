import internal from 'stream';
import * as apid from '../../../../api';
import IPlayList from '../IPlayList';

/**
 * 外部機器 (DLNA) の録画をサーバーで圧縮して配信するときの指定。
 * 画質の選び方は録画 (元 TS) と同じ (mode / profile)。復号したデータは保存せず、その場でエンコーダへ流す。
 */
export interface ExternalStreamOption {
    playbackSession?: apid.RecordedStreamOption['playbackSession'];
    deviceId: number;
    itemId: number;
    /** 版の番号 (1 始まり) */
    resourceIndex: number;
    /** 開始位置 (秒)。機器が時間シークを広告した版だけ 0 より大きくできる */
    playPosition: number;
    mode?: number;
    profile?: string;
    audioTrack?: apid.AudioTrackSpecifier;
    /** 全サービスの録画から再生するサービス (TS の program_number)。省略は全体 */
    serviceId?: number;
}

export interface StreamResponse {
    streamId: apid.StreamId;
    stream: internal.Readable;
}

export interface LiveHLSStartInfo {
    streamId: apid.StreamId;
    liveTimeshiftEnabled: boolean;
}

export default interface IStreamApiModel {
    startLiveAacStream(option: apid.LiveAudioStreamOption): Promise<StreamResponse>;
    startRecordedAacStream(option: apid.RecordedAudioStreamOption): Promise<StreamResponse>;
    startLiveM2TsStream(option: apid.LiveStreamOption): Promise<StreamResponse>;
    startLiveOriginalMpeg2Stream(option: apid.LiveStreamOption): Promise<StreamResponse>;
    startLiveM2TsLLStream(option: apid.LiveStreamOption): Promise<StreamResponse>;
    startLiveWebmStream(option: apid.LiveStreamOption): Promise<StreamResponse>;
    startMp4Stream(option: apid.LiveStreamOption): Promise<StreamResponse>;
    startLiveHLSStream(option: apid.LiveStreamOption): Promise<LiveHLSStartInfo>;
    startRecordedWebMStream(option: apid.RecordedStreamOption): Promise<StreamResponse>;
    startRecordedMp4Stream(option: apid.RecordedStreamOption): Promise<StreamResponse>;
    startRecordedM2TsLLStream(option: apid.RecordedStreamOption): Promise<StreamResponse>;
    startRecordedHLSStream(option: apid.RecordedStreamOption): Promise<apid.StreamId>;
    startRecordedOfflineHLSStream(option: apid.RecordedStreamOption): Promise<StreamResponse>;
    startExternalM2TsLLStream(option: ExternalStreamOption): Promise<StreamResponse>;
    startExternalHLSStream(option: ExternalStreamOption): Promise<apid.StreamId>;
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
