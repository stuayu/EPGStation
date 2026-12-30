import { inject, injectable } from 'inversify';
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

@injectable()
class StreamManageModel implements IStreamManageModel {
    private log: ILogger;
    private executeManagementModel: IExecutionManagementModel;
    private socketIO: ISocketIOManageModel;
    private sessions: { [streamId: number]: PlaybackStreamContext } = {};
    private streams: { [streamId: number]: IStreamBaseModel<any> } = {};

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
        // 実行権取得
        const exeId = await this.executeManagementModel.getExecution(StreamManageModel.START_STREAM_PRIORITY);
        const finalize = () => {
            this.executeManagementModel.unLockExecution(exeId);
        };

        // stream id 割当
        const streamId = this.getEmptyStreamId();
        this.streams[streamId] = stream;
        if (session !== undefined) {
            this.sessions[streamId] = session;
            this.playbackSessions.attachStream(session.playbackSessionId, session.generation, streamId);
            stream.setPlaybackSession?.(this.playbackSessions, session, streamId);
            const liveChannelId = stream.getLiveChannelId?.() ?? null;
            if (liveChannelId !== null) {
                this.playbackSessions.attachChannel(session.playbackSessionId, session.generation, liveChannelId);
            }
        }
        this.log.stream.info(`start stream: ${streamId.toString(10)}`);

        try {
            await stream.start(streamId);
        } catch (err: any) {
            this.log.stream.error('start stream error');
            this.log.stream.error(err);
            finalize();
            // 開始失敗は配信が始まっていないため STREAM_STOPPED は出さず、世代だけ閉じる
            const session = this.sessions[streamId];
            delete this.sessions[streamId];
            await this.stop(streamId, false, 'manual', stream);
            if (session !== undefined) this.playbackSessions.stop(session.playbackSessionId, session.generation);
            throw err;
        }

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

        // stream 停止時に停止させる
        stream.setExitStream(async () => {
            finalize();
            // 引数なしの catch() は rejection を捕まえないため必ずハンドラを渡す
            // (ここは呼び出し元が無いコールバックなので、握りつぶさないと unhandledRejection になる)
            await this.stop(streamId, false, stream.getStopReason?.() ?? 'upstream-end', stream).catch(err => {
                this.log.stream.error(`stop stream error: ${streamId}`);
                this.log.stream.error(err);
            });
        });

        finalize();
        this.socketIO.notifyClient();

        return streamId;
    }

    /**
     * 空いている streamId を返す
     * @return apid.StreamId
     */
    private getEmptyStreamId(): apid.StreamId {
        let newStreamId = 0;
        while (true) {
            if (typeof this.streams[newStreamId] === 'undefined') {
                return newStreamId;
            }

            newStreamId++;
        }
    }

    /**
     * ストリームを停止する
     * @param streamId: apid.StreamId
     * @param isForce?: boolean 強制的に停止させるか
     * @return Promise<void>
     */
    public async stop(
        streamId: apid.StreamId,
        isForce: boolean = false,
        reason: StreamStopReason = 'manual',
        expected?: IStreamBaseModel<any>,
    ): Promise<void> {
        // 実行権取得
        const exeId = await this.executeManagementModel.getExecution(
            isForce ? StreamManageModel.FOURCE_STOP_STREAM_PRIORITY : StreamManageModel.STOP_STREAM_PRIORITY,
        );
        const finalize = () => {
            this.executeManagementModel.unLockExecution(exeId);
        };

        if (typeof this.streams[streamId] === 'undefined') {
            finalize();

            return;
        }

        const current = this.streams[streamId];
        if ((current.scopedControl || expected) && current !== expected) {
            finalize();
            throw new Error('StreamIsUndefined');
        }
        // セッションは停止の開始時に取り外す (同時に来た2回目の stop で STREAM_STOPPED を二重に出さないため)
        const session = this.sessions[streamId];
        delete this.sessions[streamId];
        await this.streams[streamId].stop().catch(err => {
            this.log.stream.error(`stop stream error ${streamId}`);
            if (session !== undefined) this.sessions[streamId] = session;
            finalize();
            throw err;
        });
        delete this.streams[streamId];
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

        finalize();
        this.socketIO.notifyClient();

        this.log.stream.info(`stop stream ${streamId} (${reason})`);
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
        if (!current || ((current.scopedControl || expected) && current !== expected)) {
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
