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
    /** 世代が実際に使用するライブ上流のバックエンドを紐付ける。 */
    attachBackend(playbackSessionId: string, generation: number, backendId: string): void;
    /** 世代に視聴中の channelId を紐付ける。上流の切替をこの世代へ診断として届けるために使う */
    attachChannel(playbackSessionId: string, generation: number, channelId: number): void;
    emit(playbackSessionId: string, generation: number, input: PlaybackDiagnosticInput): PlaybackDiagnosticEvent | null;
    stop(playbackSessionId: string, generation: number): void;
    get(playbackSessionId: string, userId: number | null): PlaybackSessionSnapshot | null;
}
