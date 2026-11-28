import * as apid from '../../../../api';
export default interface ISeriesEpisodesApiModel {
    list(seriesId: number, offset: number, limit: number): Promise<apid.SeriesEpisodesResult | null>;
}
