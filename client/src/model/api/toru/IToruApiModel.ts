import * as apid from '../../../../../api';
import {
    ToruConnectionTestRequest,
    ToruConnectionTestResponse,
    ToruCountsResponse,
    ToruRankingQuery,
    ToruRankingResponse,
    ToruRefreshResponse,
    ToruStatusResponse,
} from './ToruTypes';

export default interface IToruApiModel {
    getCounts(programIds: apid.ProgramId[], regionId?: number): Promise<ToruCountsResponse>;
    getRanking(query: ToruRankingQuery): Promise<ToruRankingResponse>;
    getStatus(): Promise<ToruStatusResponse>;
    refresh(): Promise<ToruRefreshResponse>;
    testConnection(body: ToruConnectionTestRequest): Promise<ToruConnectionTestResponse>;
}
