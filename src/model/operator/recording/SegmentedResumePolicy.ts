import Reserve from '../../../db/entities/Reserve';
import Recorded from '../../../db/entities/Recorded';
import RecordingSession from '../../../db/entities/RecordingSession';
import IConfigFile from '../../IConfigFile';

export interface ResumeEventIdentity {
    eventId: number;
    startAt: number;
}

/** 再起動前と予約の同一性を照合。時刻変更・番組ID再利用・期限切れを推測で許容しない。 */
export function canResumeSegmentedReservation(
    reserve: Reserve,
    recorded: Recorded,
    session: RecordingSession,
    config: IConfigFile,
    now = Date.now(),
): boolean {
    if (
        process.platform === 'win32' ||
        config.recording?.storageContinuationEnabled !== true ||
        config.recording.storageContinuationRestartEnabled !== true ||
        config.recording.reconnectEnabled === false ||
        recorded.isRecording !== true ||
        reserve.isSkip === true ||
        reserve.isOverlap === true ||
        !Number.isSafeInteger(now) ||
        !Number.isSafeInteger(reserve.startAt) ||
        !Number.isSafeInteger(reserve.endAt) ||
        now < reserve.startAt ||
        now >= reserve.endAt ||
        reserve.id !== session.reserveId ||
        recorded.id !== session.recordedId ||
        reserve.channelId !== session.channelId ||
        reserve.channelId !== recorded.channelId ||
        reserve.startAt !== session.scheduledStartAt ||
        reserve.endAt !== session.scheduledEndAt ||
        reserve.programId !== session.programId ||
        reserve.programId !== recorded.programId
    )
        return false;
    if (reserve.programId === null) return reserve.isTimeSpecified === true && session.isTimeSpecified === true;
    return (
        config.recording.storageContinuationProgramRestartEnabled === true &&
        config.recording.programStreamMode !== 'program' &&
        reserve.isTimeSpecified === false &&
        session.isTimeSpecified === false &&
        resumeEventIdentity(reserve) !== null
    );
}

export function resumeEventIdentity(reserve: Reserve): ResumeEventIdentity | null {
    const id = reserve.programId;
    if (
        id === null ||
        !Number.isSafeInteger(id) ||
        id <= 0 ||
        Math.floor(id / 100000) !== reserve.channelId ||
        id % 100000 > 65535 ||
        !Number.isSafeInteger(reserve.startAt) ||
        reserve.startAt < 0
    )
        return null;
    return { eventId: id % 100000, startAt: Math.floor(reserve.startAt / 1000) * 1000 };
}
