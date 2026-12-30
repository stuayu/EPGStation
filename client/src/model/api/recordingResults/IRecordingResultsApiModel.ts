import * as apid from '../../../../../api';

export interface RecordingResultsOption {
    result?: 'completed' | 'partial' | 'failed' | 'canceled';
    from?: number;
    to?: number;
    ruleId?: number;
    keyword?: string;
    isHalfWidth?: boolean;
    offset?: number;
    limit?: number;
}

export default interface IRecordingResultsApiModel {
    getResults(option: RecordingResultsOption): Promise<apid.RecordingResultList>;
    getResult(sessionId: number): Promise<apid.RecordingResultDetail>;
    startContinuationMerge(sessionId: number): Promise<apid.ContinuationMergeStatus>;
    getContinuationMergeStatus(sessionId: number): Promise<apid.ContinuationMergeStatus | undefined>;
}
