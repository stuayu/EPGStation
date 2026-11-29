import * as apid from '../../../../api';

export type SeriesRepairOption = apid.SeriesRepairOption;
export type SeriesRepairStatus = apid.SeriesRepairStatus;

/**
 * 自動メタデータ修復 (SERIES-04) の管理 API の業務ロジック。
 * 実行は Operator が行うので、IPC で依頼する
 */
export default interface ISeriesRepairApiModel {
    /**
     * 自動メタデータ修復を開始する (既に実行中なら現在の状態を返す)
     * @param option: SeriesRepairOption
     * @return Promise<SeriesRepairStatus>
     */
    start(option: SeriesRepairOption): Promise<SeriesRepairStatus>;

    /**
     * 進捗と直近の実行結果を返す
     * @return Promise<SeriesRepairStatus>
     */
    getStatus(): Promise<SeriesRepairStatus>;

    /**
     * 実行中の修復を止める
     * @return Promise<void>
     */
    cancel(): Promise<void>;
}
