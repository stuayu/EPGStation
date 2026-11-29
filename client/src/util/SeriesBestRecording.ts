import type * as apid from '../../../api';
import { selectSeriesRecordings } from '../../../src/util/SeriesRecordingSelector';
import { toSelectorCandidate } from './NextEpisodeResolver';

/**
 * 再生可能な録画が複数ある話数に限り、共通選別器の最上位と品質理由を返す。
 * 最上位でも異常・品質不明なら勧めない (選別器は欠落を品質不明より上に置くため)
 */
export function recommendEpisodeRecording(episode: apid.SeriesEpisodeGroup): { recordedId: number; reason: string } | null {
    const candidates = episode.broadcasts.flatMap(broadcast => broadcast.recordings).map(toSelectorCandidate);
    const selected = selectSeriesRecordings(candidates);
    const isNormal = selected[0]?.qualityLevel === 'verified-normal' || selected[0]?.qualityLevel === 'assumed-normal';
    return selected.length >= 2 && isNormal ? { recordedId: selected[0].recordedId, reason: selected[0].reasons[0] } : null;
}
