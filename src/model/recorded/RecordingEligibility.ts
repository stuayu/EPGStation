/** A non-recording row with no capture result is an imported recording and is complete for analysis. */
export type RecordingCompletionFields = {
    isRecording?: boolean;
    recordingStatus?: string | null;
};

export const isCompletedRecording = <T extends RecordingCompletionFields>(
    recorded: T | null | undefined,
): recorded is T & { isRecording: false } =>
    recorded !== null &&
    typeof recorded !== 'undefined' &&
    recorded.isRecording === false &&
    (recorded.recordingStatus === 'completed' ||
        recorded.recordingStatus === null ||
        typeof recorded.recordingStatus === 'undefined');
