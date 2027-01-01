import { inject, injectable } from 'inversify';
import * as apid from '../../../../../api';
import IRepositoryModel from '../IRepositoryModel';
import IStreamApiModel, { PlaybackQueryPreference } from './IStreamApiModel';
import { ClientCapabilities } from '@/util/ClientCapabilityUtil';
import { normalizeStreamPlayPosition } from '../../../../../src/util/StreamPlayPosition';
import { currentPlaybackSessionId } from '@/util/PlaybackSessionRegistry';

@injectable()
export default class StreamApiModel implements IStreamApiModel {
    private repository: IRepositoryModel;

    constructor(@inject('IRepositoryModel') repository: IRepositoryModel) {
        this.repository = repository;
    }

    /**
     * ストリーム情報を取得する
     * @param isHalfWidth: boolean 半角で取得するか
     * @return Promise<apid.StreamInfo>
     */
    public async getStreamInfo(isHalfWidth: boolean, signal?: AbortSignal): Promise<apid.StreamInfo> {
        const result = await this.repository.get('/streams', {
            signal,
            params: {
                isHalfWidth: isHalfWidth,
            },
        });

        return result.data;
    }

    /**
     * ライブ HLS ストリームを開始する
     * @param channelId: apid.ChannelId
     * @param mode: number
     * @return Promise<apid.StreamId>
     */
    public async startLiveHLS(
        channelId: apid.ChannelId,
        mode: number,
        audioTrack?: apid.AudioTrackSpecifier,
        profile?: string,
        disableLiveTimeshift?: boolean,
        timeoutMs?: number,
    ): Promise<{ streamId: apid.StreamId; liveTimeshiftEnabled?: boolean }> {
        const result = await this.repository.get(`/streams/live/${channelId}/hls`, {
            ...(timeoutMs === undefined ? {} : { timeout: timeoutMs }),
            params: {
                mode: mode,
                audioTrack: audioTrack,
                profile: profile,
                ...(disableLiveTimeshift === true ? { disableLiveTimeshift: true } : {}),
                // 視聴画面が生きている間は同じ論理視聴の ID を付ける (画質切替でも ID は変えない)
                playbackSessionId: currentPlaybackSessionId() ?? undefined,
            },
        });

        return result.data;
    }

    /**
     * 録画 HLS ストリームを開始する
     * @param videoFileId: apid.VideoFileId
     * @param ss: number 再生位置
     * @param mode: ストリーミング設定
     * @return Promise<apid.StreamId>
     */
    public async startRecordedHLS(
        videoFileId: apid.VideoFileId,
        ss: number,
        mode: number,
        audioTrack?: apid.AudioTrackSpecifier,
        profile?: string,
        timeoutMs?: number,
    ): Promise<apid.StreamId> {
        const result = await this.repository.get(`/streams/recorded/${videoFileId}/hls`, {
            ...(timeoutMs === undefined ? {} : { timeout: timeoutMs }),
            params: {
                ss: normalizeStreamPlayPosition(ss),
                mode: mode,
                audioTrack: audioTrack,
                profile: profile,
                playbackSessionId: currentPlaybackSessionId() ?? undefined,
            },
        });

        return result.data.streamId;
    }

    /**
     * 外部機器 (DLNA) の録画を、サーバーで圧縮して HLS で配信する
     */
    public async startExternalDlnaHLS(
        deviceId: number,
        itemId: number,
        resource: number,
        ss: number,
        profile: string,
        serviceId: number | null = null,
    ): Promise<apid.StreamId> {
        const result = await this.repository.get(`/dlna/devices/${deviceId}/items/${itemId}/hls`, {
            params: {
                resource: resource,
                service: serviceId ?? undefined,
                ss: normalizeStreamPlayPosition(ss),
                profile: profile,
                playbackSessionId: currentPlaybackSessionId() ?? undefined,
            },
        });

        return result.data.streamId;
    }

    /**
     * 指定したストリームを停止
     * @param streamId: apid.StreamId
     * @return Promise<void>
     */
    public async stop(streamId: apid.StreamId, timeoutMs?: number): Promise<void> {
        await this.repository.delete(`/streams/${streamId}`, timeoutMs === undefined ? undefined : { timeout: timeoutMs });
    }

    /**
     * 全てのストリームを停止
     * @return Promise<void>
     */
    public async stopAll(): Promise<void> {
        await this.repository.delete('/streams');
    }

    /**
     * 指定したストリームの停止タイマーを更新する
     * @param streamId: apid.StreamId
     * @return Promise<void>
     */
    public async keep(streamId: apid.StreamId, timeoutMs?: number, signal?: AbortSignal): Promise<void> {
        await this.repository.put(`/streams/${streamId}/keep`, undefined, { timeout: timeoutMs, signal });
    }

    /**
     * ライブ再生の画質選択肢を取得する
     */
    public async getLivePlaybackOptions(channelId: apid.ChannelId, client: ClientCapabilities, requestedPresetId?: string, container?: apid.PlaybackContainer, preference?: PlaybackQueryPreference): Promise<apid.PlaybackOptions> {
        const result = await this.repository.get(`/streams/live/${channelId}/playback-options`, { params: { ...client, profile: requestedPresetId, container, ...(preference ?? {}) } });

        return result.data;
    }

    /**
     * 録画再生の画質選択肢を取得する
     */
    public async getRecordedPlaybackOptions(videoFileId: apid.VideoFileId, client: ClientCapabilities, requestedPresetId?: string, container?: apid.PlaybackContainer, preference?: PlaybackQueryPreference): Promise<apid.PlaybackOptions> {
        const result = await this.repository.get(`/videos/${videoFileId}/playback-options`, { params: { ...client, profile: requestedPresetId, container, ...(preference ?? {}) } });

        return result.data;
    }
}
