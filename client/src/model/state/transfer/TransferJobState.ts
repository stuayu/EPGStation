import { inject, injectable } from 'inversify';
import ITransferApiModel from '../../api/transfer/ITransferApiModel';
import { TransferJobDetail, TransferJobQuery, TransferJobView, TransferProgressPayload } from '../../api/transfer/TransferTypes';
import { mergeTransferProgress } from '../../../util/TransferUtil';
import ITransferJobState from './ITransferJobState';

@injectable()
class TransferJobState implements ITransferJobState {
    private jobs: TransferJobView[] = [];
    private total: number = 0;
    // 古い応答が新しい絞り込みの一覧を上書きしないための世代
    private loadGeneration: number = 0;

    constructor(@inject('ITransferApiModel') private apiModel: ITransferApiModel) {}

    public async fetchJobs(query: TransferJobQuery, append: boolean): Promise<void> {
        const generation = ++this.loadGeneration;
        const page = await this.apiModel.list(query);
        if (generation !== this.loadGeneration) {
            return;
        }

        const views: TransferJobView[] = page.items.map(job => ({ ...job, bytesPerSec: null }));
        this.jobs = append === true ? this.jobs.concat(views) : views;
        this.total = page.total;
    }

    public getJobs(): TransferJobView[] {
        return this.jobs;
    }

    public getTotal(): number {
        return this.total;
    }

    public applyProgress(payload: TransferProgressPayload): boolean {
        const result = mergeTransferProgress(this.jobs, payload);
        this.jobs = result.jobs;

        return result.found;
    }

    public async fetchJobDetail(id: number): Promise<TransferJobDetail> {
        return await this.apiModel.get(id);
    }
}

export default TransferJobState;
