import { inject, injectable } from 'inversify';
import * as apid from '../../../../../api';
import IRepositoryModel from '../IRepositoryModel';
import IRecordingResultsApiModel, { RecordingResultsOption } from './IRecordingResultsApiModel';

@injectable()
export default class RecordingResultsApiModel implements IRecordingResultsApiModel {
    constructor(@inject('IRepositoryModel') private repository: IRepositoryModel) {}

    /** 録画結果を検索する */
    public async getResults(option: RecordingResultsOption): Promise<apid.RecordingResultList> {
        return (await this.repository.get('/recording-results', { params: option })).data;
    }

    /** 録画結果と接続試行を取得する */
    public async startContinuationMerge(sessionId: number): Promise<apid.ContinuationMergeStatus> {
        return (await this.repository.post(`/recording-results/${sessionId}/continuation-merge`, {})).data;
    }

    public async getContinuationMergeStatus(sessionId: number): Promise<apid.ContinuationMergeStatus | undefined> {
        return (await this.repository.get(`/recording-results/${sessionId}/continuation-merge`)).data.status;
    }

    public async getResult(sessionId: number): Promise<apid.RecordingResultDetail> {
        return (await this.repository.get(`/recording-results/${sessionId}`)).data;
    }
}
