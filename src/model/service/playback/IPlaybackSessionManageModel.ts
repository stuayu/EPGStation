import { PlaybackDiagnosticEvent, PlaybackSessionSnapshot } from '../../../../api';

export type PlaybackDiagnosticInput = Omit<
    PlaybackDiagnosticEvent,
    'playbackSessionId' | 'generation' | 'streamId' | 'backendId' | 'sequence' | 'timestamp'
> & { streamId?: number | null; backendId?: string | null };

export interface PlaybackSessionGeneration {
    playbackSessionId: string;
    generation: number;
}

export default interface IPlaybackSessionManageModel {
    begin(playbackSessionId: string | undefined, userId: number | null): PlaybackSessionGeneration;
    attachStream(playbackSessionId: string, generation: number, streamId: number): void;
    emit(playbackSessionId: string, generation: number, input: PlaybackDiagnosticInput): PlaybackDiagnosticEvent | null;
    stop(playbackSessionId: string, generation: number): void;
    get(playbackSessionId: string, userId: number | null): PlaybackSessionSnapshot | null;
}
