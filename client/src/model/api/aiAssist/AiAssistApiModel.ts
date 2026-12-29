import { inject, injectable } from 'inversify';
import * as apid from '../../../../../api';
import IRepositoryModel from '../IRepositoryModel';
import IAiAssistApiModel from './IAiAssistApiModel';

@injectable()
export default class AiAssistApiModel implements IAiAssistApiModel {
    constructor(@inject('IRepositoryModel') private readonly repository: IRepositoryModel) {}

    public async preview(option: apid.AiAssistOption): Promise<apid.AiAssistPreview> {
        return (await this.repository.post('/ai-assist/preview', option)).data;
    }

    public async run(option: apid.AiAssistPreviewOption): Promise<apid.AiAssistRunResult> {
        return (await this.repository.post('/ai-assist/run', option)).data;
    }

    public async search(option: apid.RuleSearchOption): Promise<apid.AiAssistSearchResult> {
        return (await this.repository.post('/ai-assist/search', { option })).data;
    }
}
