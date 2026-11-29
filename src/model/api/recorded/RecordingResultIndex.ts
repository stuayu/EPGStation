import * as apid from '../../../../api';
import { deriveRecordingGaps, RecordingGapAttempt } from '../../operator/recording/RecordingGapUtil';
import type { RecordingResultStatus } from '../../../util/RecordingResult';

/** 録画結果の索引に使うセッションの最小情報 */
export interface RecordingResultSessionRow {
    id: number;
    recordedId: number | null;
    resultStatus: RecordingResultStatus | null;
}

/** 録画結果の索引に使う接続 attempt の最小情報 */
export interface RecordingResultAttemptRow extends RecordingGapAttempt {
    sessionId: number;
    attemptNo: number;
}

/**
 * 欠落秒数を求める。区間の終わりが確定しない (再接続後にデータが来ていない) 区間が
 * 1 つでもあれば合計を確定できないので null を返す (クライアントの従来判定と同じ扱い)
 * @param attempts 1 セッション分の attempt (attemptNo 順でなくてもよい)
 * @return 欠落秒数。attempt が無い場合は 0
 */
export function calcRecordingGapSec(attempts: RecordingGapAttempt[]): number | null {
    const gaps = deriveRecordingGaps(attempts);
    if (gaps.some(gap => gap.endAt === undefined)) return null;
    const totalMs = gaps.reduce((sum, gap) => sum + Math.max(0, (gap.endAt ?? gap.startAt) - gap.startAt), 0);
    // 1 秒未満の欠落も「欠落あり」として残すため切り上げる
    return totalMs > 0 ? Math.ceil(totalMs / 1000) : 0;
}

/**
 * 録画 ID ごとの録画結果 (status と欠落秒数) を索引化する。
 * 1 つの録画に複数セッションがある場合は、結果が確定している最新 (ID が最大) のセッションを採る。
 * 結果が確定したセッションが無い録画は索引に入らない (= recordingResult を付けない)。
 * @param sessions 対象録画に紐づくセッション
 * @param attempts 対象セッションの attempt (まとめて取得したもの)
 * @return recordedId → 録画結果
 */
export function buildRecordedRecordingResultIndex(
    sessions: RecordingResultSessionRow[],
    attempts: RecordingResultAttemptRow[],
): Map<number, apid.RecordedRecordingResult> {
    const latestByRecordedId = new Map<number, RecordingResultSessionRow>();
    for (const session of sessions) {
        if (session.recordedId === null || session.resultStatus === null) continue;
        const current = latestByRecordedId.get(session.recordedId);
        if (current === undefined || current.id < session.id) latestByRecordedId.set(session.recordedId, session);
    }

    const attemptsBySession = new Map<number, RecordingResultAttemptRow[]>();
    for (const attempt of attempts) {
        const group = attemptsBySession.get(attempt.sessionId) ?? [];
        group.push(attempt);
        attemptsBySession.set(attempt.sessionId, group);
    }

    const index = new Map<number, apid.RecordedRecordingResult>();
    for (const [recordedId, session] of latestByRecordedId) {
        if (session.resultStatus === null) continue;
        const ordered = [...(attemptsBySession.get(session.id) ?? [])].sort((a, b) => a.attemptNo - b.attemptNo);
        index.set(recordedId, {
            status: session.resultStatus,
            gapSec: calcRecordingGapSec(ordered),
        });
    }
    return index;
}
