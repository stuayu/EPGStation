import type { SeriesRepairReason, SeriesRepairState } from './SeriesRepairPolicy';

/**
 * 録画 1 件の補完結果。修復状態の保存に使う
 */
export interface SeriesRepairOutcome {
    state: Extract<SeriesRepairState, 'succeeded' | 'no-data' | 'transient-failed' | 'manual-locked' | 'excluded'>;
    reason: SeriesRepairReason | null;
}

export default interface ISeriesRecordingRepairer {
    /**
     * 録画 1 件を補完する。
     * - 未リンクの録画 (未確定キュー) は SeriesResolver.resolve() を LLM 無しで通す
     * - リンク済みの録画は、所属 (seriesId) と既存の話数・放送回を変えず、欠落している話数・サブタイトル・放送回だけを埋める
     * 手動確定・手動紐付けの録画には書かない。外部 API の失敗では何も書かず transient-failed を返す
     * @param recordedId: number
     * @return Promise<SeriesRepairOutcome>
     */
    repair(recordedId: number): Promise<SeriesRepairOutcome>;
}
