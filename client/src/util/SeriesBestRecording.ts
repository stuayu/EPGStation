import type * as apid from '../../../api';
import type { RecordedQualityReasonCode } from '../../../api';
import { selectSeriesRecordings } from '../../../src/util/SeriesRecordingSelector';
import { toSelectorCandidate } from './NextEpisodeResolver';

/** 品質不明 (unknown) の不足理由を画面に出す日本語。サーバが判定時に付けた code を表示用へ変える */
export const QUALITY_REASON_LABEL: Partial<Record<RecordedQualityReasonCode, string>> = {
    'no-drop-log': 'Dropログなし',
    'no-session': '録画セッション情報なし',
    'inspection-pending': '品質検査待ち',
    'storage-offline': '保存先オフライン',
    'analysis-failed': 'ファイル解析失敗',
    'insufficient-evidence': '判定材料不足',
};

const FALLBACK_UNKNOWN_REASON = '判定材料不足';

/**
 * 品質不明の不足理由を「・」で連ねた文字列にする。理由が無い (サーバが付けていない) ときは判定材料不足とする
 * @param codes 不足理由の code (RecordedQualityReasonCode)。未指定は null 扱い
 * @return 表示用の文字列 (重複は除く)
 */
export function describeUnknownQualityReasons(codes: readonly RecordedQualityReasonCode[] | null | undefined): string {
    const labels = (codes ?? []).map(code => QUALITY_REASON_LABEL[code]).filter((label): label is string => label !== undefined);
    const unique = [...new Set(labels)];
    return unique.length > 0 ? unique.join('・') : FALLBACK_UNKNOWN_REASON;
}

/**
 * 再生可能な録画が複数ある話数に限り、共通選別器の最上位と品質理由を返す。
 * 最上位でも異常・品質不明なら勧めない (選別器は欠落を品質不明より上に置くため)。
 * 正常相当 (assumed-normal) も勧める。録画結果かファイル検査で異常が無いと確認できたものだけがこの level になり、
 * 理由は「異常情報なし」で検証済み正常 (ドロップログ有り) とは区別される。
 * @param episode 話数グループ
 * @return おすすめの録画 ID と理由。無ければ null
 */
export function recommendEpisodeRecording(episode: apid.SeriesEpisodeGroup): { recordedId: number; reason: string } | null {
    const candidates = episode.broadcasts.flatMap(broadcast => broadcast.recordings).map(toSelectorCandidate);
    const selected = selectSeriesRecordings(candidates);
    const isNormal = selected[0]?.qualityLevel === 'verified-normal' || selected[0]?.qualityLevel === 'assumed-normal';
    return selected.length >= 2 && isNormal ? { recordedId: selected[0].recordedId, reason: selected[0].reasons[0] } : null;
}
