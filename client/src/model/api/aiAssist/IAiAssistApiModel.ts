import * as apid from '../../../../../api';

export default interface IAiAssistApiModel {
    preview(option: apid.AiAssistOption): Promise<apid.AiAssistPreview>;
    run(option: apid.AiAssistPreviewOption): Promise<apid.AiAssistRunResult>;
    search(option: apid.RuleSearchOption): Promise<apid.AiAssistSearchResult>;
}
