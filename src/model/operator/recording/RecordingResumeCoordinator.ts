import * as path from 'path';
import { RecordingResumeInfo } from './IRecorderModel';
import IConfigFile from '../../IConfigFile';
import { countRecordingGaps } from './RecordingGapUtil';
import { RecordingSessionState } from './RecordingSessionState';
import { continuationOrdinal, MAX_CONTINUATION_ORDINAL } from './RecordingContinuationPlan';

export interface RecordingResumePreparation {
    filePath: string;
    fileOffset: number;
    attemptCount: number;
    gapCount: number;
    closeReasons: Array<string | null>;
}

/** 復帰先と session / attempt から復帰用状態を組み立てる */
export default class RecordingResumeCoordinator {
    /** 復帰用の保存先と集計値を解決する */
    public static prepare(info: RecordingResumeInfo, config: IConfigFile): RecordingResumePreparation | null {
        if (info.recorded.endReason === 'storage-segmented') {
            const previous = info.previousContinuation;
            if (
                !previous ||
                config.recording?.storageContinuationEnabled !== true ||
                config.recording?.storageContinuationRestartEnabled !== true ||
                previous.primaryDevice === undefined ||
                continuationOrdinal(previous) >= MAX_CONTINUATION_ORDINAL ||
                previous.recordedId !== info.recorded.id ||
                previous.videoFileId !== info.videoFile.id ||
                previous.sessionId !== info.session.id ||
                previous.reserveId !== info.session.reserveId
            )
                return null;
        } else if (info.previousContinuation !== undefined) return null;
        const parent =
            info.videoFile.parentDirectoryName === 'tmp'
                ? config.recordedTmp
                : config.recorded.find(dir => dir.name === info.videoFile.parentDirectoryName)?.path;
        if (parent === undefined) return null;
        const lastDataAttempt = [...info.attempts].reverse().find(attempt => typeof attempt.firstDataAt === 'number');
        const hasOpenGap =
            info.session?.state === RecordingSessionState.RECONNECTING && typeof lastDataAttempt?.endedAt === 'number';

        return {
            filePath: path.join(parent, info.videoFile.filePath),
            fileOffset: info.previousContinuation === undefined ? info.videoFile.size : 0,
            attemptCount: info.attempts.length,
            gapCount: countRecordingGaps(info.attempts) + (hasOpenGap === true ? 1 : 0),
            closeReasons: [
                ...info.attempts.map(attempt => attempt.closeReason),
                ...(info.session?.state === RecordingSessionState.RECONNECTING ? ['process-restart'] : []),
            ],
        };
    }
}
