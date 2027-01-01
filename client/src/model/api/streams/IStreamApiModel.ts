import * as apid from '../../../../../api';
import { ClientCapabilities } from '@/util/ClientCapabilityUtil';

/**
 * 端末の設定画面が持つ再生の既定値。playback-options API のクエリへ渡す
 */
export type PlaybackQueryPreference = {
    preferHdr?: string;
    preferCorrection?: string;
    saveData?: boolean;
};

/** ライブ HLS 開始時のサーバー選択。通常窓へフォールバックした場合は false。 */
export interface LiveHLSStartResult {
    streamId: apid.StreamId;
    liveTimeshiftEnabled?: boolean;
}

export default interface IStreamApiModel {
    getStreamInfo(isHalfWidth: boolean, signal?: AbortSignal): Promise<apid.StreamInfo>;
    startLiveHLS(
        channelId: apid.ChannelId,
        mode: number,
        audioTrack?: apid.AudioTrackSpecifier,
        profile?: string,
        disableLiveTimeshift?: boolean,
        timeoutMs?: number,
    ): Promise<LiveHLSStartResult>;
    startRecordedHLS(
        videoFileId: apid.VideoFileId,
        ss: number,
        mode: number,
        audioTrack?: apid.AudioTrackSpecifier,
        profile?: string,
        timeoutMs?: number,
    ): Promise<apid.StreamId>;
    /**
     * 外部機器 (DLNA) の録画を、サーバーで圧縮して HLS で配信する (復号したデータは保存しない)。
     * @param deviceId 機器 ID
     * @param itemId 録画 ID
     * @param resource 版の番号 (1 始まり)
     * @param ss 開始位置 (秒)。機器が時間シークを広告した版だけ 0 より大きくできる
     * @param profile 配信プロファイル id
     * @param serviceId 全サービスの録画から再生するサービス (TS の program_number)。省略は全体
     */
    startExternalDlnaHLS(deviceId: number, itemId: number, resource: number, ss: number, profile: string, serviceId?: number | null): Promise<apid.StreamId>;
    stop(streamId: apid.StreamId, timeoutMs?: number): Promise<void>;
    stopAll(): Promise<void>;
    keep(streamId: apid.StreamId, timeoutMs?: number, signal?: AbortSignal): Promise<void>;
    getLivePlaybackOptions(channelId: apid.ChannelId, client: ClientCapabilities, requestedPresetId?: string, container?: apid.PlaybackContainer, preference?: PlaybackQueryPreference): Promise<apid.PlaybackOptions>;
    getRecordedPlaybackOptions(videoFileId: apid.VideoFileId, client: ClientCapabilities, requestedPresetId?: string, container?: apid.PlaybackContainer, preference?: PlaybackQueryPreference): Promise<apid.PlaybackOptions>;
}
