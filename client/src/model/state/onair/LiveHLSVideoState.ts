import { inject, injectable } from 'inversify';
import * as apid from '../../../../../api';
import IStreamApiModel from '../../api/streams/IStreamApiModel';
import ILiveHLSVideoState from './ILiveHLSVideoState';
import { startHlsKeepAlive } from '../../../util/HlsKeepAlive';

@injectable()
class LiveHLSVideoState implements ILiveHLSVideoState {
    private streamApiModel: IStreamApiModel;
    private streamId: apid.StreamId | null = null;
    private streamIds = new Set<apid.StreamId>();
    private keepStops = new Map<apid.StreamId, () => void>();
    private onStreamLost: (() => void) | null = null;
    private startGeneration = 0;
    private liveTimeshiftByStreamId = new Map<apid.StreamId, boolean>();

    constructor(@inject('IStreamApiModel') streamApiModel: IStreamApiModel) {
        this.streamApiModel = streamApiModel;
    }

    /**
     * ストリーム開始
     * @param channelId: apid.ChannelId
     * @param mode: number
     * @param audioTrack?: apid.AudioTrackSpecifier 再生する音声トラック (省略時は主音声)
     * @return Promise<void>
     */
    public async start(channelId: apid.ChannelId, mode: number, audioTrack?: apid.AudioTrackSpecifier): Promise<apid.StreamId> {
        const generation = ++this.startGeneration;
        const startInfo = await this.streamApiModel.startLiveHLS(channelId, mode, audioTrack, undefined, undefined, 60000);
        const streamId = startInfo.streamId;
        if (generation !== this.startGeneration) {
            await this.streamApiModel.stop(streamId).catch(err => console.error(err));
            throw new Error('LiveHLSStartSuperseded');
        }
        this.streamId = streamId;
        this.liveTimeshiftByStreamId.set(streamId, startInfo.liveTimeshiftEnabled === true);
        this.streamIds.add(streamId);

        // 表示中と準備中の両方を維持する。失効通知は現在の配信だけに適用する。
        this.keepStops.set(streamId, startHlsKeepAlive(this.streamApiModel, streamId, () => {
            this.keepStops.delete(streamId);
            this.streamIds.delete(streamId);
            this.liveTimeshiftByStreamId.delete(streamId);
            if (this.streamId === streamId) {
                this.streamId = [...this.streamIds].at(-1) ?? null;
                this.onStreamLost?.();
            }
        }));
        // 再試行が重なった場合は、最も古い表示中の配信と新候補だけを残す。
        const ids = [...this.streamIds];
        for (const obsolete of ids.slice(1, -1)) void this.stopStream(obsolete).catch(err => console.error(err));
        return streamId;
    }

    /**
     * ストリーム停止
     * @return Promise<void>
     */
    public async stop(): Promise<void> {
        this.invalidatePendingStart();
        for (const stopKeep of this.keepStops.values()) stopKeep();
        this.keepStops.clear();

        const streamIds = [...this.streamIds];
        this.streamIds.clear();
        this.streamId = null;
        this.liveTimeshiftByStreamId.clear();
        let firstError: unknown = null;
        for (const streamId of streamIds) {
            try {
                await this.streamApiModel.stop(streamId);
            } catch (err) {
                firstError ??= err;
            }
        }
        if (firstError !== null) throw firstError;
    }

    /** 保留中の開始要求を無効化し、遅れて返る streamId を回収する。 */
    public invalidatePendingStart(): void {
        this.startGeneration++;
    }

    public setOnStreamLost(callback: (() => void) | null): void {
        this.onStreamLost = callback;
    }

    /** 所有している配信だけを、延長を止めてから回収する。 */
    public async stopStream(streamId: apid.StreamId): Promise<void> {
        if (!this.streamIds.delete(streamId)) return;
        this.keepStops.get(streamId)?.();
        this.keepStops.delete(streamId);
        this.liveTimeshiftByStreamId.delete(streamId);
        if (this.streamId === streamId) this.streamId = [...this.streamIds].at(-1) ?? null;
        await this.streamApiModel.stop(streamId);
    }

    public async stopCurrentStream(): Promise<void> {
        if (this.streamId !== null) await this.stopStream(this.streamId);
    }

    public async stopCandidateStream(): Promise<void> {
        if (this.streamIds.size > 1 && this.streamId !== null) await this.stopStream(this.streamId);
    }

    public async stopPreviousStream(): Promise<void> {
        const current = this.streamId;
        const results = await Promise.allSettled([...this.streamIds].filter(id => id !== current).map(id => this.stopStream(id)));
        const failure = results.find(result => result.status === 'rejected');
        if (failure?.status === 'rejected') throw failure.reason;
    }

    /**
     * streamId を返す
     * @return apid.StreamId | null
     */
    public getStreamId(): apid.StreamId | null {
        return this.streamId;
    }

    /** サーバーがこの視聴セッションでディスク保持窓を有効にしたか。 */
    public isTimeshiftEnabled(): boolean {
        return this.streamId !== null && this.liveTimeshiftByStreamId.get(this.streamId) === true;
    }

    /**
     * ストリームが有効になったか
     * @return Promise<boolean> true で有効
     */
    public async isEnabled(signal?: AbortSignal): Promise<boolean> {
        const info = await this.streamApiModel.getStreamInfo(true, signal);

        for (const item of info.items) {
            if (item.streamId === this.streamId && item.isEnable === true) {
                return true;
            }
        }

        return false;
    }
}


export default LiveHLSVideoState;
