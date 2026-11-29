import type {
    RecordedQuality,
    RecordedQualityInput,
    RecordedQualityInspection,
    RecordedQualityReason,
} from '../../api';

/** これ以上のスクランブルを継続的な異常として扱う。 */
export const SCRAMBLING_THRESHOLD = 100;
/** この値を超えるドロップ・エラーを重大な異常として扱う。 */
export const DROP_ERROR_THRESHOLD = 10;

type Counts = RecordedQuality['counts'];

/**
 * ファイル検査が「異常なし」と言えるほど揃っているか。
 * 検査範囲のクリーン判定は未検査 (null) を許す。false (検査範囲に異常あり) は含めない。
 * @param inspection ファイル検査結果
 * @return 検査が無い・どれか否定なら false
 */
function isInspectionPositive(inspection: RecordedQualityInspection | null): boolean {
    return (
        inspection !== null &&
        inspection.fileExists &&
        inspection.containerParsed &&
        inspection.hasVideoOrAudio &&
        inspection.durationPlausible &&
        inspection.inspectedRangeClean !== false
    );
}

/**
 * ドロップログが無い録画を判定する。正常相当 (assumed-normal) は録画結果またはファイル検査で
 * 異常が無いと確認できた場合だけ。足りない根拠は unknown の reasons に積む。
 * 根拠の組み合わせ:
 * - 録画結果が完了 (completed) かつ欠落 0 秒 + ファイル検査が肯定
 * - 録画セッションが無い旧録画・取り込み録画 + ファイル検査が肯定
 * ファイルの存在・ffprobe 成功・セッション正常終了だけでは正常相当にしない (検査の肯定を必須にする)
 * @param input 判定材料 (dropLog は null であること)
 * @param reasons 判定理由 (呼び出し側の積んだ分の後ろへ追加される)
 * @param counts 数値 (ドロップログが無いので null)
 * @return 判定結果 (assumed-normal または unknown)
 */
function judgeWithoutDropLog(
    input: RecordedQualityInput,
    reasons: RecordedQualityReason[],
    counts: Counts,
): RecordedQuality {
    const inspection = input.inspection ?? null;
    const recordingResult = input.recordingResult;
    const noSession = recordingResult === null;
    const sessionNormal =
        recordingResult !== null && recordingResult.status === 'completed' && recordingResult.gapSec === 0;
    // 録画結果の根拠: セッション無し (旧録画・取り込み録画) か、完了して欠落 0 秒と確認できたもの
    const resultEvidence = noSession || sessionNormal;
    const storageOffline = input.storageOffline === true;
    const analysisFailed = input.analysisFailed === true;
    const blocked = storageOffline || analysisFailed;

    if (resultEvidence && !blocked && isInspectionPositive(inspection)) {
        reasons.push({
            code: 'assumed-normal',
            message: noSession
                ? '録画セッション情報はありませんが、ファイル検査に異常はなく、ドロップログもありません。'
                : '録画セッションは正常終了し欠落はありませんでした。ファイル検査に異常はなく、ドロップログはありません。',
        });
        return { level: 'assumed-normal', severity: 'none', reasons, counts };
    }

    reasons.push({ code: 'unknown', message: '録画品質を判定する情報が不足しています。' });
    // この関数はドロップログが無いときだけ呼ばれる
    reasons.push({ code: 'no-drop-log', message: 'ドロップログがありません。' });
    if (noSession) reasons.push({ code: 'no-session', message: '録画セッション情報がありません。' });
    // 結果はあるが完了・欠落 0 秒と確認できない、またはファイル検査が否定している
    if ((recordingResult !== null && !sessionNormal) || (inspection !== null && !isInspectionPositive(inspection))) {
        reasons.push({
            code: 'insufficient-evidence',
            message: '録画結果またはファイル検査から、異常が無いと確認できる材料が足りません。',
        });
    }
    if (inspection === null && resultEvidence && !blocked) {
        reasons.push({ code: 'inspection-pending', message: 'ファイルの品質検査が行われていません。' });
    }
    if (storageOffline) {
        reasons.push({
            code: 'storage-offline',
            message: '保存先が切断・削除されているため、ファイルを確認できません。',
        });
    }
    if (analysisFailed) {
        reasons.push({
            code: 'analysis-failed',
            message: 'ファイルの解析に失敗したため、異常の有無を確認できません。',
        });
    }
    return { level: 'unknown', severity: 'none', reasons, counts };
}

/**
 * 録画品質を判定する。判定順は次のとおり。
 * スクランブル・デコード異常 → 失敗・部分録画・確認済み欠落 → ドロップ・エラー → 検証済み正常 (ドロップログ有りの実測のみ)
 * → 根拠を持つ正常相当 (assumed-normal) → 品質不明 (unknown)
 * @param input 判定材料。inspection / storageOffline / analysisFailed は未指定なら従来どおりの判定になる
 * @return 判定結果 (数値を捏造しない。counts はドロップログが無ければ null)
 */
export function evaluateRecordedQuality(input: RecordedQualityInput): RecordedQuality {
    const log = input.dropLog;
    const counts: Counts =
        log === null ? null : { error: log.errorCnt, drop: log.dropCnt, scrambling: log.scramblingCnt };
    const reasons: RecordedQualityReason[] = [];
    const inspection = input.inspection ?? null;
    const scrambled = log !== null && log.scramblingCnt >= SCRAMBLING_THRESHOLD;
    // 検査範囲のデコード・スクランブル異常は実測の異常として扱う (スクランブル検出と同じ level)
    const decodeFailed = inspection !== null && inspection.inspectedRangeClean === false;
    const status = input.recordingResult?.status;
    const gapSec = input.recordingResult?.gapSec;
    const incomplete = status === 'partial' || status === 'failed' || (gapSec != null && gapSec > 0);
    const dropped = log !== null && (log.dropCnt > 0 || log.errorCnt > 0);
    if (scrambled || decodeFailed) {
        const message =
            scrambled && decodeFailed
                ? 'スクランブルが継続して検出され、検査範囲でもデコード異常がありました。'
                : scrambled
                  ? 'スクランブルが継続して検出されました。'
                  : '検査範囲でデコードまたはスクランブルの異常が検出されました。';
        reasons.push({ code: 'scramble-detected', message });
    }
    if (incomplete) reasons.push({ code: 'incomplete', message: '録画結果に欠落があります。' });
    if (dropped) reasons.push({ code: 'drop-detected', message: 'ドロップまたはエラーが検出されました。' });
    if (scrambled || decodeFailed) return { level: 'scramble-detected', severity: 'error', reasons, counts };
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
    return judgeWithoutDropLog(input, reasons, counts);
}
