import { inject, injectable } from 'inversify';
import * as apid from '../../../../../../api';
import IStreamApiModel from '../../..//api/streams/IStreamApiModel';
import IRecordedApiModel from '../../../api/recorded/IRecordedApiModel';
import IVideoApiModel from '../../../api/video/IVideoApiModel';
import IRecordedHLSStreamingVideoState from './IRecordedHLSStreamingVideoState';
import RecordedStreamingVideoState from './RecordedStreamingVideoState';

@injectable()
class RecordedHLSStreamingVideoState extends RecordedStreamingVideoState implements IRecordedHLSStreamingVideoState {
    private streamApiModel: IStreamApiModel;
    private streamId: apid.StreamId | null = null;
    private keepTimerId: ReturnType<typeof setTimeout> | undefined;

    private isStarting: boolean = false;
    private onStreamLost: (() => void) | null = null;

    constructor(
        @inject('IStreamApiModel') streamApiModel: IStreamApiModel,
        @inject('IVideoApiModel') videoApiModel: IVideoApiModel,
        @inject('IRecordedApiModel') recordedApiModel: IRecordedApiModel,
    ) {
        super(videoApiModel, recordedApiModel);

        this.streamApiModel = streamApiModel;
    }

    /**
     * ストリーム開始
     * @param videoFileId: apid.VideoFileId
     * @param playPosition: number 再生位置
     * @param mode: number
     * @param audioTrack?: apid.AudioTrackSpecifier 再生する音声トラック (省略時は主音声)
     * @return Promise<void>
     */
    public async start(
        videoFileId: apid.VideoFileId,
        playPosition: number,
        mode: number,
        audioTrack?: apid.AudioTrackSpecifier,
        profile?: string,
    ): Promise<void> {
        if (this.isStarting === true) {
            return;
        }

        if (this.streamId !== null) {
            await this.stop();
        }

        this.isStarting = true;
        try {
            this.streamId = await this.streamApiModel.startRecordedHLS(
                videoFileId, playPosition, mode, audioTrack, profile, RecordedHLSStreamingVideoState.REQUEST_TIMEOUT_MS,
            );
            this.isStarting = false;
        } catch (err) {
            this.isStarting = false;
            throw err;
        }

        // Keep the captured allocation only; a slow request must not pile up or keep its successor.
        const id = this.streamId;
        let keepInFlight = false;
        this.keepTimerId = setInterval(async () => {
            if (id === null || id !== this.streamId || keepInFlight) return;
            keepInFlight = true;
            try {
                await this.streamApiModel.keep(id);
            } catch (error) {
                console.error(error);
                // 画面ロックなどで keep が途切れるとサーバは配信を止める。作り直し済みの古い id は無視する
                if (id === this.streamId && (error as { response?: { status?: number } } | null)?.response?.status === 404) {
                    clearInterval(this.keepTimerId);
                    this.keepTimerId = undefined;
                    this.onStreamLost?.();
                }
            } finally {
                keepInFlight = false;
            }
        }, RecordedHLSStreamingVideoState.KEEP_INTERVAL * 1000);
    }

    /**
     * ストリーム停止
     * @return Promise<void>
     */
    public async stop(): Promise<void> {
        if (typeof this.keepTimerId !== 'undefined') {
            clearInterval(this.keepTimerId);
            this.keepTimerId = undefined;
        }

        const id = this.streamId;
        this.streamId = null;
        if (id !== null) {
            try {
                await this.streamApiModel.stop(id, RecordedHLSStreamingVideoState.REQUEST_TIMEOUT_MS);
            } catch (error) {
                // A vanished allocation is already stopped. On an ambiguous failure, do not
                // retry a bare ID later: keep is off and the server lease will expire.
                if (typeof error !== 'object' || error === null || (error as { response?: { status?: number } }).response?.status !== 404) {
                    throw error;
                }
            }
        }
    }

    public setOnStreamLost(listener: () => void): void {
        this.onStreamLost = listener;
    }

    /**
     * streamId を返す
     * @return apid.StreamId | null
     */
    public getStreamId(): apid.StreamId | null {
        return this.streamId;
    }

    /**
     * ストリームが有効になったか
     * @return Promise<boolean> true で有効
     */
    public async isEnabled(): Promise<boolean> {
        const info = await this.streamApiModel.getStreamInfo(true);

        for (const item of info.items) {
            if (item.streamId === this.streamId && item.isEnable === true) {
                return true;
            }
        }

        return false;
    }
}

namespace RecordedHLSStreamingVideoState {
    export const KEEP_INTERVAL = 10;
    export const REQUEST_TIMEOUT_MS = 30_000;
}

export default RecordedHLSStreamingVideoState;
