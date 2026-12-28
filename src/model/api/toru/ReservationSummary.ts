import * as apid from '../../../../api';

/**
 * 番組 1 件に紐づく予約・録画の行から、予約状態の要約を作る。
 * ランキングと番組詳細の同時放送候補で同じ判定を使うため、ToruApiModel から移した。
 * @param reserves その番組の予約行
 * @param recorded その番組の録画行
 * @return 予約状態の要約
 */
export function reservationSummary(reserves: any[], recorded: any[]): apid.ToruReservationSummary {
    const completedRecords = recorded.filter(row => !row.isRecording && row.recordingStatus === 'completed');
    const hasUnconfirmedRecording = recorded.some(row => !row.isRecording && row.recordingStatus !== 'completed');
    const status: apid.ToruReservationStatus = recorded.some(row => row.isRecording)
        ? 'recording'
        : reserves.some(row => row.isConflict)
          ? 'conflict'
          : reserves.some(row => row.isSkip)
            ? 'skipped'
            : reserves.some(row => row.isOverlap)
              ? 'duplicate'
              : completedRecords.length > 0
                ? 'recorded'
                : reserves.some(row => row.ruleId !== null)
                  ? 'rule'
                  : reserves.length > 0
                    ? 'manual'
                    : hasUnconfirmedRecording
                      ? 'unknown'
                      : 'unreserved';
    return {
        status,
        reserveIds: reserves.map(row => row.id),
        recordedIds: recorded.map(row => row.id),
        ruleId: reserves.find(row => row.ruleId !== null)?.ruleId ?? undefined,
    };
}
