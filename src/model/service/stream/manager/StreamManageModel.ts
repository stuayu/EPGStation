import { inject, injectable } from 'inversify';
import { randomInt } from 'crypto';
import * as apid from '../../../../../api';
import IExecutionManagementModel from '../../../IExecutionManagementModel';
import ILogger from '../../../ILogger';
import ILoggerModel from '../../../ILoggerModel';
import ISocketIOManageModel from '../../socketio/ISocketIOManageModel';
import IStreamBaseModel, { LiveStreamInfo, RecordedStreamInfo } from '../base/IStreamBaseModel';
import IStreamManageModel, {
    PlaybackStreamContext,
    StreamInfoWithStreamId,
    StreamStopReason,
} from './IStreamManageModel';
import IPlaybackSessionManageModel from '../../playback/IPlaybackSessionManageModel';

interface StreamLifecycle {
    starting: boolean;
    cancelled: boolean;
    exited: boolean;
    startDone: Promise<void>;
    finishStart: () => void;
    stopping?: Promise<void>;
    cancel: () => void;
    cancelSignal: Promise<void>;
}

@injectable()
class StreamManageModel implements IStreamManageModel {
    private log: ILogger;
    private executeManagementModel: IExecutionManagementModel;
    private socketIO: ISocketIOManageModel;
    private sessions: { [streamId: number]: PlaybackStreamContext } = {};
    private streams: { [streamId: number]: IStreamBaseModel<any> } = {};
    private lifecycles: { [streamId: number]: StreamLifecycle } = {};
    // 開始時のチューナー・エンコーダ・空き容量確認は従来どおり直列化する。
    private startQueue: Promise<void> = Promise.resolve();
    private static readonly MAX_STREAM_ID = 0x7fffffff;
    private static nextStreamId = randomInt(1, StreamManageModel.MAX_STREAM_ID + 1);
    private static allocatedStreamIds = 0;
    // 開始待ちの列と開始処理それぞれの期限。固まった1本が全配信の開始と終了処理を塞がないようにする。
    private static startTimeoutMs = 60000;
    // 停止に失敗した配信を残さないための自動再試行間隔
    private static stopRetryDelaysMs = [1000, 5000, 15000];

    constructor(
        @inject('ILoggerModel') logger: ILoggerModel,
        @inject('IExecutionManagementModel') executeManagementModel: IExecutionManagementModel,
        @inject('ISocketIOManageModel') socketIO: ISocketIOManageModel,
        @inject('IPlaybackSessionManageModel') private playbackSessions: IPlaybackSessionManageModel,
    ) {
        this.log = logger.getLogger();
        this.executeManagementModel = executeManagementModel;
        this.socketIO = socketIO;
    }

    /**
     * ストリームを開始する
     * @param stream: IStreamBase<any> setOption() した状態で渡す
     * @return Promise<apid.StreamId>
     */
    public async start(stream: IStreamBaseModel<any>, session?: PlaybackStreamContext): Promise<apid.StreamId> {
        const exeId = await this.executeManagementModel.getExecution(StreamManageModel.START_STREAM_PRIORITY);
        let streamId: number;
        let lifecycle: StreamLifecycle;
        try {
            if (StreamManageModel.allocatedStreamIds >= StreamManageModel.MAX_STREAM_ID)
                throw new Error('StreamIdExhausted');
            streamId = StreamManageModel.nextStreamId;
            StreamManageModel.nextStreamId = streamId === StreamManageModel.MAX_STREAM_ID ? 1 : streamId + 1;
            StreamManageModel.allocatedStreamIds++;
            let finishStart!: () => void;
            const startDone = new Promise<void>(resolve => {
                finishStart = resolve;
            });
            let cancel!: () => void;
            const cancelSignal = new Promise<void>(resolve => {
                cancel = resolve;
            });
            lifecycle = {
                starting: true,
                cancelled: false,
                exited: false,
                startDone,
                finishStart,
                cancel,
                cancelSignal,
            };
            this.lifecycles[streamId] = lifecycle;
            this.streams[streamId] = stream;
            if (session !== undefined) {
                this.sessions[streamId] = session;
                this.playbackSessions.attachStream(session.playbackSessionId, session.generation, streamId);
                stream.setPlaybackSession?.(this.playbackSessions, session, streamId);
                const liveChannelId = stream.getLiveChannelId?.() ?? null;
                if (liveChannelId !== null)
                    this.playbackSessions.attachChannel(session.playbackSessionId, session.generation, liveChannelId);
            }
        } finally {
            this.executeManagementModel.unLockExecution(exeId);
        }
        this.log.stream.info(`start stream: ${streamId.toString(10)}`);
        stream.setExitStream(() => {
            if (lifecycle.starting) {
                lifecycle.exited = true;
                return;
            }
            if (lifecycle.stopping) return;
            void this.stop(streamId, false, stream.getStopReason?.() ?? 'upstream-end', stream).catch(err => {
                this.log.stream.error(`stop stream error: ${streamId}`);
                this.log.stream.error(err);
            });
        });
        const previous = this.startQueue;
        let releaseStart!: () => void;
        this.startQueue = new Promise<void>(resolve => {
            releaseStart = resolve;
        });
        try {
            // 順番待ちは停止要求で直ちに抜ける。開始処理中の停止は、確保した資源を回収するため決着を待つ。
            await this.within(Promise.race([previous, lifecycle.cancelSignal]), 'StreamStartQueueTimeout');
            if (lifecycle.cancelled || lifecycle.exited) throw new Error('StreamStartCancelled');
            const starting = stream.start(streamId);
            try {
                await this.within(starting, 'StreamStartTimeout');
            } catch (err: any) {
                if (err?.message === 'StreamStartTimeout') {
                    // 期限後に確保された資源も回収する
                    void starting
                        .catch(() => undefined)
                        .then(() => stream.stop())
                        .catch(lateError => this.log.stream.error(lateError));
                }
                throw err;
            }
            if (lifecycle.cancelled || lifecycle.exited) throw new Error('StreamStartCancelled');
            if (session !== undefined) {
                this.playbackSessions.emit(session.playbackSessionId, session.generation, {
                    streamId,
                    origin: 'server',
                    severity: 'info',
                    certainty: 'confirmed',
                    errorCode: 'STREAM_STARTED',
                    message: '配信を開始しました',
                    recoverable: true,
                    retryable: false,
                    resolved: false,
                });
            }
            this.socketIO.notifyClient();
            return streamId;
        } catch (err: any) {
            lifecycle.cancelled = true;
            this.log.stream.error('start stream error');
            this.log.stream.error(err);
            // 開始エラーを主原因として返し、停止失敗も記録する。残存時は管理画面から再試行可能。
            for (let attempt = 0; attempt < 2; attempt++) {
                try {
                    await this.cleanupStream(streamId, stream, false, 'manual');
                    break;
                } catch (cleanupError: any) {
                    this.log.stream.error(`start cleanup error: ${streamId}`);
                    this.log.stream.error(cleanupError);
                }
            }
            if (this.streams[streamId] === stream) this.scheduleStopRetry(streamId, stream, 'manual', 0);
            const context = this.sessions[streamId];
            delete this.sessions[streamId];
            if (context !== undefined) this.playbackSessions.stop(context.playbackSessionId, context.generation);
            // 回収の成否に関わらず、一覧の表示を更新させる
            this.socketIO.notifyClient();
            throw err;
        } finally {
            lifecycle.starting = false;
            lifecycle.finishStart();
            // 順番を待たずに抜けた場合も、先行する開始を追い越させない
            void previous.then(releaseStart);
        }
    }

    public async stop(
        streamId: apid.StreamId,
        _isForce: boolean = false,
        reason: StreamStopReason = 'manual',
        expected?: IStreamBaseModel<any>,
    ): Promise<void> {
        const current = this.streams[streamId];
        if (!current) return;
        if ((current.scopedControl || expected) && current !== expected) throw new Error('StreamIsUndefined');
        const lifecycle = this.lifecycles[streamId];
        if (lifecycle.starting) {
            lifecycle.cancelled = true;
            lifecycle.cancel();
            await lifecycle.startDone;
            if (this.streams[streamId] !== current) return;
        }
        if (lifecycle.stopping) return lifecycle.stopping;
        // Promise を先に登録して stop() からの同期的な終了通知を抑止する。
        const stopping = Promise.resolve().then(() => this.cleanupStream(streamId, current, true, reason));
        lifecycle.stopping = stopping;
        try {
            await stopping;
        } catch (err: any) {
            this.log.stream.error(`stop stream error: ${streamId}`);
            this.log.stream.error(err);
            this.scheduleStopRetry(streamId, current, reason, 0);
            throw err;
        } finally {
            if (lifecycle.stopping === stopping) lifecycle.stopping = undefined;
        }
    }

    private async within<T>(promise: Promise<T>, errorCode: string): Promise<T> {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            return await Promise.race([
                promise,
                new Promise<never>((_, reject) => {
                    timer = setTimeout(() => reject(new Error(errorCode)), StreamManageModel.startTimeoutMs);
                }),
            ]);
        } finally {
            clearTimeout(timer);
        }
    }

    private scheduleStopRetry(
        streamId: number,
        stream: IStreamBaseModel<any>,
        reason: StreamStopReason,
        attempt: number,
    ): void {
        const delay = StreamManageModel.stopRetryDelaysMs[attempt];
        if (delay === undefined) return;
        setTimeout(() => {
            const lifecycle = this.lifecycles[streamId];
            if (this.streams[streamId] !== stream || lifecycle.stopping) return;
            const stopping = this.cleanupStream(streamId, stream, true, reason);
            lifecycle.stopping = stopping;
            void stopping
                .catch(err => {
                    this.log.stream.error(`retry stop stream error: ${streamId}`);
                    this.log.stream.error(err);
                    this.scheduleStopRetry(streamId, stream, reason, attempt + 1);
                })
                .finally(() => {
                    if (lifecycle.stopping === stopping) lifecycle.stopping = undefined;
                });
        }, delay).unref();
    }

    private async cleanupStream(
        streamId: number,
        stream: IStreamBaseModel<any>,
        notify: boolean,
        reason: StreamStopReason,
    ): Promise<void> {
        await stream.stop();
        if (this.streams[streamId] !== stream) return;
        delete this.streams[streamId];
        delete this.lifecycles[streamId];
        if (notify) {
            const session = this.sessions[streamId];
            delete this.sessions[streamId];
            if (session !== undefined) {
                this.playbackSessions.emit(session.playbackSessionId, session.generation, {
                    streamId,
                    origin: 'server',
                    severity: 'info',
                    certainty: 'confirmed',
                    errorCode: 'STREAM_STOPPED',
                    message: '配信を停止しました',
                    detail: { reason },
                    recoverable: true,
                    retryable: false,
                    resolved: false,
                });
                this.playbackSessions.stop(session.playbackSessionId, session.generation);
            }
            this.socketIO.notifyClient();
            this.log.stream.info(`stop stream ${streamId} (${reason})`);
        }
    }

    /**
     * すべてのストリームを停止する
     */
    public async stopAll(includeScoped = false): Promise<void> {
        for (const streamId in this.streams) {
            if (!includeScoped && this.streams[streamId].scopedControl) continue;
            await this.stop(parseInt(streamId, 10), true, 'manual', this.streams[streamId]).catch(err => {
                this.log.system.error(err);
            });
        }
    }

    /**
     * 指定したストリームを停止しないように停止タイマー情報を更新させる
     * @param streamId: apid.StreamId
     */
    public keep(streamId: apid.StreamId, expected?: IStreamBaseModel<any>): void {
        const current = this.streams[streamId];
        if (
            !current ||
            this.lifecycles[streamId]?.stopping ||
            this.lifecycles[streamId]?.cancelled ||
            ((current.scopedControl || expected) && current !== expected)
        ) {
            throw new Error('StreamIsUndefined');
        }

        this.streams[streamId].keep();
    }

    /**
     * ストリーム情報を返す
     * @param streamId: apid.StreamId
     * @return LiveStreamInfo | RecordedStreamInfo
     */
    public getStreamInfo(streamId: apid.StreamId): LiveStreamInfo | RecordedStreamInfo {
        if (typeof this.streams[streamId] === 'undefined' || this.streams[streamId].scopedControl) {
            throw new Error('StreamIsNotFound');
        }

        return this.streams[streamId].getInfo();
    }

    /**
     * すべてのストリーム情報を返す
     * @return StreamInfoWithStreamId[]
     */
    public getStreamInfos(includeScoped = false): StreamInfoWithStreamId[] {
        const result: StreamInfoWithStreamId[] = [];
        for (const streamId in this.streams) {
            if (!includeScoped && this.streams[streamId].scopedControl) continue;
            result.push({
                streamId: parseInt(streamId, 10),
                info: this.streams[streamId].getInfo(),
            });
        }

        return result;
    }
}

namespace StreamManageModel {
    export const START_STREAM_PRIORITY = 1;
    export const STOP_STREAM_PRIORITY = 1;
    export const FOURCE_STOP_STREAM_PRIORITY = 10;
}

export default StreamManageModel;
