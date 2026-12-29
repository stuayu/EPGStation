import * as apid from '../../../../api';
import { HeavyAnalysisBenchmarkStatus } from '../../recorded/analysis/HeavyAnalysisManageModel';
import { HeavyAnalysisKind } from '../../recorded/analysis/HeavyAnalysisGate';

export default interface IHeavyAnalysisBenchmarkApiModel {
    start(kind: HeavyAnalysisKind, recordedId: apid.RecordedId): Promise<HeavyAnalysisBenchmarkStatus>;
    get(jobId: string): Promise<HeavyAnalysisBenchmarkStatus | null>;
}
