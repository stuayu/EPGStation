import VideoQualityInspectionRecord from '../../db/entities/VideoQualityInspection';
import type { QualityInspectionRowLike, QualityInspectionState } from '../series/SeriesQualityInspectionPolicy';

/**
 * 動画ファイル ID → 検査行 (判定材料の組み立てに使う)
 */
export type QualityInspectionRows = Map<number, QualityInspectionRowLike>;

/**
 * 動画ファイルごとの検査行を更新するときの値 (動画ファイル ID と録画 ID は別引数で渡す)。
 * undefined の項目は既存の値を残す (検査できなかった回に、保存済みの要約を消さないため)
 */
export interface QualityInspectionPatch {
    state: QualityInspectionState;
    reason: string | null;
    attemptCount: number;
    lastAttemptAt: number | null;
    nextAttemptAt: number | null;
    inspectedAt?: number | null;
    analysisVersion?: number;
    fileSize?: number | null;
    fileMtimeMs?: number | null;
    summaryJson?: string | null;
}

/**
 * 検査候補の動画ファイル 1 件 (録画が録画中でないもの)
 */
export interface QualityInspectionCandidateRow {
    videoFileId: number;
    recordedId: number;
    parentDirectoryName: string;
    filePath: string;
    type: string;
    // DB 上のファイルサイズ (byte)
    size: number;
    // 録画の開始・終了 (ms)。再生時間の見積もりに使う。取れなければ null
    recordedStartAt: number | null;
    recordedEndAt: number | null;
}

/**
 * 検査対象の絞り込み。all は全録画、recordedIds は録画 ID の集合、seriesIds はそのシリーズにリンク済みの録画
 */
export interface QualityInspectionScopeFilter {
    scope: 'all' | 'series' | 'recorded';
    seriesIds?: number[];
    recordedIds?: number[];
}

export default interface IVideoQualityInspectionDB {
    /**
     * 動画ファイル 1 件の検査行を引く
     * @param videoFileId: number
     * @return Promise<VideoQualityInspectionRecord | null> 一度も検査していなければ null
     */
    findByVideoFileId(videoFileId: number): Promise<VideoQualityInspectionRecord | null>;

    /**
     * 複数の動画ファイルの検査行をまとめて引く (IN 句は内部で分割する)
     * @param videoFileIds: number[]
     * @return Promise<VideoQualityInspectionRecord[]>
     */
    findByVideoFileIds(videoFileIds: number[]): Promise<VideoQualityInspectionRecord[]>;

    /**
     * 動画ファイル 1 件の検査行を保存する (無ければ作成、あれば更新)
     * @param videoFileId: number
     * @param recordedId: number
     * @param patch: QualityInspectionPatch
     * @param now: number
     * @return Promise<void>
     */
    save(videoFileId: number, recordedId: number, patch: QualityInspectionPatch, now: number): Promise<void>;

    /**
     * 異常終了で running のまま残った行を pending へ戻す
     * @param now: number
     * @return Promise<number> 戻した件数
     */
    resetRunning(now: number): Promise<number>;

    /**
     * 検査状態ごとの件数を返す (件数 0 の状態も含める)
     * @return Promise<Record<string, number>>
     */
    countByState(): Promise<Record<string, number>>;

    /**
     * 検査候補の動画ファイルを id 昇順で取得する (録画中の録画は含めない)。
     * 検査要否の判定 (ファイルの stat) は呼び出し側で行う
     * @param afterVideoFileId: number
     * @param limit: number
     * @param scope: QualityInspectionScopeFilter
     * @return Promise<QualityInspectionCandidateRow[]>
     */
    findCandidates(
        afterVideoFileId: number,
        limit: number,
        scope: QualityInspectionScopeFilter,
    ): Promise<QualityInspectionCandidateRow[]>;

    /**
     * 検査候補の動画ファイル数を数える (findCandidates と同じ条件)
     * @param scope: QualityInspectionScopeFilter
     * @return Promise<number>
     */
    countCandidates(scope: QualityInspectionScopeFilter): Promise<number>;
}
