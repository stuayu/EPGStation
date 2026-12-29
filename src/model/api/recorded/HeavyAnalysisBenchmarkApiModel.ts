import { inject, injectable } from 'inversify';
import * as apid from '../../../../api';
import IIPCClient from '../../ipc/IIPCClient';
import { HeavyAnalysisBenchmarkStatus } from '../../recorded/analysis/HeavyAnalysisManageModel';
import { HeavyAnalysisKind } from '../../recorded/analysis/HeavyAnalysisGate';
import IHeavyAnalysisBenchmarkApiModel from './IHeavyAnalysisBenchmarkApiModel';

@injectable()
export default class HeavyAnalysisBenchmarkApiModel implements IHeavyAnalysisBenchmarkApiModel {
    constructor(@inject('IIPCClient') private readonly ipc: IIPCClient) {}

    public start(kind: HeavyAnalysisKind, recordedId: apid.RecordedId): Promise<HeavyAnalysisBenchmarkStatus> {
        return this.ipc.heavyAnalysis.startBenchmark(kind, recordedId);
    }

    public get(jobId: string): Promise<HeavyAnalysisBenchmarkStatus | null> {
        return this.ipc.heavyAnalysis.getBenchmarkStatus(jobId);
    }
}
