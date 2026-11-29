import * as apid from '../../../../api';

export default interface ISeriesCollectionApiModel {
    /**
     * シリーズの話数ごとの収集状態を返す (シリーズ詳細のヒートマップ)。
     * 判定は SeriesCollection.buildSeriesCollection() に任せ、この関数は DB・実ファイル・EPG から材料を集めるだけにする
     * @param seriesId: number
     * @param now: number 判定時刻 (ms)。省略時は現在時刻
     * @return Promise<apid.SeriesCollection | null> シリーズが無い場合は null
     */
    get(seriesId: number, now?: number): Promise<apid.SeriesCollection | null>;
}
