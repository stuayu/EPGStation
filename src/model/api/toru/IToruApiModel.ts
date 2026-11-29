import * as apid from '../../../../api';

export default interface IToruApiModel {
    counts(programIds?: number[], regionId?: number, groupId?: 1 | 2 | 5): Promise<apid.ToruCountsResponse>;
    ranking(query: Record<string, unknown>): Promise<apid.ToruRankingResponse>;
    status(): Promise<apid.ToruStatusResponse>;
    refresh(): Promise<apid.ToruRefreshResponse>;
}
