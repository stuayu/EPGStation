import * as apid from '../../../../api';

export type SeriesQualityInspectionOption = apid.SeriesQualityInspectionOption;
export type SeriesQualityInspectionStatus = apid.SeriesQualityInspectionStatus;

/**
 * 録画品質の自動検査 (SERIES-05) の管理 API の業務ロジック。
 * 実行は Operator が行うので、IPC で依頼する
 */
export default interface ISeriesQualityInspectionApiModel {
    /**
     * 録画品質の自動検査を開始する (既に実行中なら現在の状態を返す)
     * @param option: SeriesQualityInspectionOption
     * @return Promise<SeriesQualityInspectionStatus>
     */
    start(option: SeriesQualityInspectionOption): Promise<SeriesQualityInspectionStatus>;

    /**
     * 進捗と直近の実行結果を返す
     * @return Promise<SeriesQualityInspectionStatus>
     */
    getStatus(): Promise<SeriesQualityInspectionStatus>;

    /**
     * 実行中の検査を止める
     * @return Promise<void>
     */
    cancel(): Promise<void>;
}
