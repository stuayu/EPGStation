/**
 * 録画ごとのシリーズ情報を書き換える保守ジョブの種別。同時には 1 つだけ走らせる
 * - backfill: 既存録画のシリーズ化バックフィル (手動・起動時・シリーズ再解析を含む)
 * - repair: 自動メタデータ修復 (SERIES-04)
 * - comment-repair: 放送回コメントの修復
 */
export type SeriesMaintenanceOwner = 'backfill' | 'repair' | 'comment-repair';

export default interface ISeriesMaintenanceLock {
    /**
     * 保守ジョブの排他を取る。既に別のジョブが保持していれば取れず false を返す (待たない)。
     * 同じ owner が既に保持している場合は false を返す (二重起動の防止)
     * @param owner: SeriesMaintenanceOwner
     * @return boolean 取れたら true
     */
    tryAcquire(owner: SeriesMaintenanceOwner): boolean;

    /**
     * 自分が保持している排他を解放する。別の owner の保持は解放しない
     * @param owner: SeriesMaintenanceOwner
     */
    release(owner: SeriesMaintenanceOwner): void;

    /**
     * 現在排他を保持しているジョブ (無ければ null)
     * @return SeriesMaintenanceOwner | null
     */
    current(): SeriesMaintenanceOwner | null;
}
