import { randomUUID } from 'crypto';
import { inject, injectable } from 'inversify';
import { PlaybackDiagnosticEvent, PlaybackSessionSnapshot } from '../../../../api';
import ISocketIOManageModel from '../socketio/ISocketIOManageModel';
import IPlaybackSessionManageModel, {
    PlaybackDiagnosticInput,
    PlaybackSessionGeneration,
} from './IPlaybackSessionManageModel';

interface Session {
    userId: number | null;
    generation: number;
    sequence: number;
    streams: Map<number, number | null>;
    active: Set<number>;
    diagnostics: PlaybackDiagnosticEvent[];
    timer: ReturnType<typeof setTimeout> | null;
}

@injectable()
export default class PlaybackSessionManageModel implements IPlaybackSessionManageModel {
    private readonly sessions = new Map<string, Session>();

    constructor(@inject('ISocketIOManageModel') private readonly socket: ISocketIOManageModel) {}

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

    /** 診断を保存して所有者へ通知する。 */
    public emit(id: string, generation: number, input: PlaybackDiagnosticInput): PlaybackDiagnosticEvent | null {
        const session = this.sessions.get(id);
        if (session === undefined || !session.streams.has(generation)) return null;
        const event: PlaybackDiagnosticEvent = {
            ...input,
            playbackSessionId: id,
            generation,
            streamId: input.streamId === undefined ? (session.streams.get(generation) ?? null) : input.streamId,
            backendId: input.backendId === undefined ? 'default' : input.backendId,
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
        while (session.streams.size - session.active.size > 200) {
            const oldest = [...session.streams.keys()].find(key => !session.active.has(key));
            if (oldest === undefined) break;
            session.streams.delete(oldest);
        }
        if (session.active.size !== 0) return;
        session.timer = setTimeout(() => this.sessions.delete(id), 10 * 60 * 1000);
        session.timer.unref();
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
