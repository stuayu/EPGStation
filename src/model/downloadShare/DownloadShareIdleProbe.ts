import { RecordingSessionState } from '../operator/recording/RecordingSessionState';

export interface DownloadShareIdleSources {
    getStreamCount(): number;
    /** DLNA の直接配信は StreamManageModel に載らないので別に数える */
    getDlnaActivity(): { live: number; recorded: number };
    findSessions(state: RecordingSessionState): Promise<unknown[]>;
}

/** 視聴も録画も無いと分かるときだけ true。分からないときは throw して unknown 扱いにする */
export async function isDownloadShareIdle(sources: DownloadShareIdleSources): Promise<boolean> {
    const viewing = (): boolean => {
        const dlna = sources.getDlnaActivity();
        return sources.getStreamCount() > 0 || dlna.live + dlna.recorded > 0;
    };
    if (viewing()) return false;
    const states = [
        RecordingSessionState.PREPARING,
        RecordingSessionState.WAITING_BOUNDARY,
        RecordingSessionState.RECORDING,
        RecordingSessionState.RECONNECTING,
        RecordingSessionState.FINALIZING,
    ];
    // Wait for all outstanding reads, even when one fails, so the next refresh cannot overlap them.
    const sessions = await Promise.allSettled(states.map(state => sources.findSessions(state)));
    if (sessions.some(result => result.status === 'rejected')) throw new Error('DownloadShareLoadUnknown');
    return sessions.every(result => result.status === 'fulfilled' && result.value.length === 0) && !viewing();
}
