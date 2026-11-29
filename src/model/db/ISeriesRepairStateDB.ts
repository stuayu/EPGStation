import SeriesRepairRecord from '../../db/entities/SeriesRepairRecord';
import type { SeriesRepairReason, SeriesRepairState } from '../series/SeriesRepairPolicy';

/**
 * 録画ごとの修復状態を更新するときの値 (録画 ID は別引数で渡す)
 */
export interface SeriesRepairStatePatch {
    state: SeriesRepairState;
    reason: SeriesRepairReason | null;
    attemptCount: number;
    lastAttemptAt: number | null;
    nextAttemptAt: number | null;
}

export default interface ISeriesRepairStateDB {
    /**
     * 録画 1 件の修復状態を引く
     * @param recordedId: number
     * @return Promise<SeriesRepairRecord | null> 一度も処理していない録画は null
     */
    findByRecordedId(recordedId: number): Promise<SeriesRepairRecord | null>;

    /**
     * 録画 1 件の修復状態を保存する (無ければ作成、あれば更新)
     * @param recordedId: number
     * @param patch: SeriesRepairStatePatch
     * @param now: number 処理時刻 (ms)
     * @return Promise<void>
     */
    save(recordedId: number, patch: SeriesRepairStatePatch, now: number): Promise<void>;

    /**
     * 異常終了などで running のまま残った録画を pending へ戻す (次回の実行で拾い直せるようにする)
     * @param now: number
     * @return Promise<number> 戻した件数
     */
    resetRunning(now: number): Promise<number>;

    /**
     * 修復状態ごとの件数を返す (画面表示用)
     * @return Promise<Record<string, number>> 件数が 0 の状態も含める
     */
    countByState(): Promise<Record<string, number>>;
}
