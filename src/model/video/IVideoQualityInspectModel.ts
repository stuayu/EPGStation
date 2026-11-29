import type { RecordedQualityInspection } from '../../../api';
import type { QualityInspectionSummary } from '../series/SeriesQualityInspectionPolicy';
import type { QualityInspectionCandidateRow } from '../db/IVideoQualityInspectionDB';

/**
 * ファイルを stat した結果。
 * - ok: 存在するファイル (サイズと更新時刻)
 * - missing: 保存先は見えるがファイルが無い
 * - offline: 保存先のディレクトリ自体が無い・アクセスできない (削除扱いにしない)
 */
export type QualityFileStat =
    | { kind: 'ok'; path: string; size: number; mtimeMs: number }
    | { kind: 'missing'; path: string }
    | { kind: 'offline' };

/**
 * 1 ファイルの検査結果
 */
export type QualityInspectOutcome =
    | { kind: 'inspected'; inspection: RecordedQualityInspection; summary: QualityInspectionSummary }
    | { kind: 'transient-failed'; reason: 'timeout' }
    | { kind: 'analysis-failed'; reason: 'ffprobe-error' | 'missing-file' }
    | { kind: 'storage-offline' };

/**
 * 録画ファイルの軽量検査 (SERIES-05 の Stage 2)。
 * ファイルの存在・サイズ・コンテナ・コーデック・再生時間を既存の ffprobe 基盤 (IVideoUtil.getDetailedInfo) で確認する。
 * 全編デコードはしない。Stage 3 (TS 構造・範囲読み取り) は別の拡張点で、既定では動かさない
 */
export default interface IVideoQualityInspectModel {
    /**
     * 保存先とファイルの状態を stat で確かめる (ファイル内容は読まない)
     * @param file: QualityInspectionCandidateRow
     * @return Promise<QualityFileStat>
     */
    stat(file: QualityInspectionCandidateRow): Promise<QualityFileStat>;

    /**
     * ffprobe でファイルを検査する。判定はしない (検査の材料を返すだけ。録画品質の判定は evaluateRecordedQuality が行う)
     * @param file: QualityInspectionCandidateRow
     * @param stat: 直前の stat で ok だった結果
     * @param expectedMs: number | null 録画の予定の長さ (ms)。不明なら null
     * @return Promise<QualityInspectOutcome>
     */
    inspect(
        file: QualityInspectionCandidateRow,
        stat: { path: string; size: number; mtimeMs: number },
        expectedMs: number | null,
    ): Promise<QualityInspectOutcome>;
}
