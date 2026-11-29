import type { RecordedQuality, RecordedQualityInput, RecordedQualityReason } from '../../api';

/** これ以上のスクランブルを継続的な異常として扱う。 */
export const SCRAMBLING_THRESHOLD = 100;
/** この値を超えるドロップ・エラーを重大な異常として扱う。 */
export const DROP_ERROR_THRESHOLD = 10;

/** 取得できたログと録画結果のみから品質を評価する。 */
export function evaluateRecordedQuality(input: RecordedQualityInput): RecordedQuality {
    const log = input.dropLog;
    const counts = log === null ? null : { error: log.errorCnt, drop: log.dropCnt, scrambling: log.scramblingCnt };
    const reasons: RecordedQualityReason[] = [];
    const scrambled = log !== null && log.scramblingCnt >= SCRAMBLING_THRESHOLD;
    const status = input.recordingResult?.status;
    const gapSec = input.recordingResult?.gapSec;
    const incomplete = status === 'partial' || status === 'failed' || (gapSec != null && gapSec > 0);
    const dropped = log !== null && (log.dropCnt > 0 || log.errorCnt > 0);
    if (scrambled) reasons.push({ code: 'scramble-detected', message: 'スクランブルが継続して検出されました。' });
    if (incomplete) reasons.push({ code: 'incomplete', message: '録画結果に欠落があります。' });
    if (dropped) reasons.push({ code: 'drop-detected', message: 'ドロップまたはエラーが検出されました。' });
    if (scrambled) return { level: 'scramble-detected', severity: 'error', reasons, counts };
    if (incomplete) return { level: 'incomplete', severity: 'error', reasons, counts };
    if (dropped && log !== null) {
        return {
            level: 'drop-detected',
            severity: log.dropCnt > DROP_ERROR_THRESHOLD || log.errorCnt > DROP_ERROR_THRESHOLD ? 'error' : 'warning',
            reasons,
            counts,
        };
    }
    if (log !== null) {
        // しきい値未満のスクランブル (選局直後などの一過性) は異常として扱わない
        reasons.push({
            code: 'verified-normal',
            message:
                log.scramblingCnt === 0
                    ? 'ドロップログに異常はありません。'
                    : '一過性のスクランブルのみで、継続的な異常はありません。',
        });
        return { level: 'verified-normal', severity: 'none', reasons, counts };
    }
    if (log === null && input.source === 'external') {
        reasons.push({ code: 'assumed-normal', message: '異常を示す情報はありません。' });
        return { level: 'assumed-normal', severity: 'none', reasons, counts };
    }
    reasons.push({ code: 'unknown', message: '録画品質を判定する情報が不足しています。' });
    return { level: 'unknown', severity: 'none', reasons, counts };
}
