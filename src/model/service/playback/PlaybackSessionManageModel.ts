import { randomUUID } from 'crypto';
import { inject, injectable, optional } from 'inversify';
import { PlaybackDiagnosticEvent, PlaybackSessionSnapshot } from '../../../../api';
import ISocketIOManageModel from '../socketio/ISocketIOManageModel';
import ILiveStreamSourceManageModel from '../stream/manager/ILiveStreamSourceManageModel';
import { LiveStreamSourceBackendSwitch } from '../stream/manager/ILiveStreamSourceManageModel';
import IPlaybackSessionManageModel, {
    PlaybackDiagnosticInput,
    PlaybackSessionGeneration,
} from './IPlaybackSessionManageModel';
import { redactPlaybackDiagnostic } from './PlaybackDiagnosticRedaction';

interface Session {
    userId: number | null;
    generation: number;
    sequence: number;
    streams: Map<number, number | null>;
    backends: Map<number, string>;
    /** 世代ごとの視聴中 channelId (ライブ配信の世代だけ持つ) */
    channels: Map<number, number>;
    active: Set<number>;
    diagnostics: PlaybackDiagnosticEvent[];
    timer: ReturnType<typeof setTimeout> | null;
}

@injectable()
export default class PlaybackSessionManageModel implements IPlaybackSessionManageModel {
    private readonly sessions = new Map<string, Session>();

    /**
     * @param socket: ISocketIOManageModel 診断の通知先
     * @param liveSources: ILiveStreamSourceManageModel 省略可。指定すると上流の切替を該当 channel の世代へ届ける
     */
    constructor(
        @inject('ISocketIOManageModel') private readonly socket: ISocketIOManageModel,
        @optional() @inject('ILiveStreamSourceManageModel') liveSources?: ILiveStreamSourceManageModel,
    ) {
        liveSources?.onBackendSwitch(event => this.onLiveBackendSwitch(event));
    }

    /** 配信の世代を開始する。所有者が異なる ID と上限超過は拒否する。 */
    public begin(playbackSessionId: string | undefined, userId: number | null): PlaybackSessionGeneration {
        const id = playbackSessionId ?? randomUUID();
        let session = this.sessions.get(id);
        if (session !== undefined && session.userId !== userId) throw new Error('Playback session not found');
        if (session === undefined) {
            if (this.sessions.size >= 200) throw new Error('Playback session limit reached');
            session = {
                userId,
                generation: 0,
                sequence: 0,
                streams: new Map(),
                backends: new Map(),
                channels: new Map(),
                active: new Set(),
                diagnostics: [],
                timer: null,
            };
            this.sessions.set(id, session);
        }
        if (session.timer !== null) {
            clearTimeout(session.timer);
            session.timer = null;
        }
        const generation = ++session.generation;
        session.streams.set(generation, null);
        session.active.add(generation);

        return { playbackSessionId: id, generation };
    }

    /** 世代に配信 ID を紐付ける。 */
    public attachStream(id: string, generation: number, streamId: number): void {
        const session = this.sessions.get(id);
        if (session?.streams.has(generation) === true) session.streams.set(generation, streamId);
    }

    /** 世代に視聴中の channelId を紐付ける。 */
    public attachChannel(id: string, generation: number, channelId: number): void {
        const session = this.sessions.get(id);
        if (session?.streams.has(generation) === true) session.channels.set(generation, channelId);
    }

    /** 世代に実際の上流バックエンドを紐付ける。 */
    public attachBackend(id: string, generation: number, backendId: string): void {
        const session = this.sessions.get(id);
        if (session?.streams.has(generation) === true) session.backends.set(generation, backendId);
    }

    /** 診断を保存して所有者へ通知する。 */
    public emit(id: string, generation: number, input: PlaybackDiagnosticInput): PlaybackDiagnosticEvent | null {
        const session = this.sessions.get(id);
        if (session === undefined || !session.streams.has(generation)) return null;
        const event: PlaybackDiagnosticEvent = {
            ...input,
            playbackSessionId: id,
            generation,
            streamId: input.streamId === undefined ? (session.streams.get(generation) ?? null) : input.streamId,
            backendId:
                input.backendId === undefined ? (session.backends.get(generation) ?? 'default') : input.backendId,
            sequence: ++session.sequence,
            timestamp: Date.now(),
        };
        session.diagnostics.push(event);
        if (session.diagnostics.length > 200) session.diagnostics.shift();
        this.socket.notifyPlaybackDiagnostic(event, session.userId);

        return event;
    }

    /** 当該世代を停止し、最後の配信停止から10分後に破棄する。 */
    public stop(id: string, generation: number): void {
        const session = this.sessions.get(id);
        if (session === undefined || !session.active.delete(generation)) return;
        session.channels.delete(generation);
        while (session.streams.size - session.active.size > 200) {
            const oldest = [...session.streams.keys()].find(key => !session.active.has(key));
            if (oldest === undefined) break;
            session.streams.delete(oldest);
            session.backends.delete(oldest);
        }
        if (session.active.size !== 0) return;
        session.timer = setTimeout(() => this.sessions.delete(id), 10 * 60 * 1000);
        session.timer.unref();
    }

    /**
     * ライブの上流が別バックエンドへ切り替わったことを、その channel を視聴中の世代へ診断として届ける。
     * 切替は上流が途切れた後の回復なので、原因は上流側 (UPSTREAM_UNREACHABLE) と推定し、切替そのものは info とする。
     * @param event: LiveStreamSourceBackendSwitch
     */
    private onLiveBackendSwitch(event: LiveStreamSourceBackendSwitch): void {
        // 候補順の変化だけでは上流の障害を示さない。
        if (event.reason === 'candidate changed') return;
        for (const [id, session] of this.sessions) {
            for (const generation of session.active) {
                if (session.channels.get(generation) !== event.channelId) continue;
                this.emit(id, generation, {
                    origin: 'upstream',
                    severity: 'info',
                    certainty: 'likely',
                    errorCode: 'UPSTREAM_UNREACHABLE',
                    message: `受信元を ${event.toBackendId} へ切り替えました`,
                    detail: {
                        fromBackendId: event.fromBackendId,
                        toBackendId: event.toBackendId,
                        reason: redactPlaybackDiagnostic(event.reason).slice(0, 200),
                    },
                    backendId: event.toBackendId,
                    recoverable: true,
                    retryable: false,
                    resolved: false,
                });
            }
        }
    }

    /** 所有者が一致するとき最新50件を返す。 */
    public get(id: string, userId: number | null): PlaybackSessionSnapshot | null {
        const session = this.sessions.get(id);
        if (session === undefined || session.userId !== userId) return null;

        return {
            playbackSessionId: id,
            generation: session.generation,
            streamId: session.streams.get(session.generation) ?? null,
            active: session.active.size !== 0,
            diagnostics: session.diagnostics.slice(-50),
        };
    }
}
