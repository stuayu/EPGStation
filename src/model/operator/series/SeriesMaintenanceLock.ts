import { injectable } from 'inversify';
import ISeriesMaintenanceLock, { SeriesMaintenanceOwner } from './ISeriesMaintenanceLock';

/**
 * 保守ジョブ (バックフィル・自動修復・放送回コメント修復) の同時実行を防ぐプロセス内の排他。
 * 同期的に取得するので、await を挟む前に取りさえすれば二重起動の隙間は生じない
 */
@injectable()
export default class SeriesMaintenanceLock implements ISeriesMaintenanceLock {
    private holder: SeriesMaintenanceOwner | null = null;

    /**
     * 排他を取る
     * @param owner: SeriesMaintenanceOwner
     * @return boolean
     */
    public tryAcquire(owner: SeriesMaintenanceOwner): boolean {
        if (this.holder !== null) return false;
        this.holder = owner;

        return true;
    }

    /**
     * 自分が保持している排他だけを解放する
     * @param owner: SeriesMaintenanceOwner
     */
    public release(owner: SeriesMaintenanceOwner): void {
        if (this.holder === owner) this.holder = null;
    }

    /**
     * 現在の保持者
     * @return SeriesMaintenanceOwner | null
     */
    public current(): SeriesMaintenanceOwner | null {
        return this.holder;
    }
}
