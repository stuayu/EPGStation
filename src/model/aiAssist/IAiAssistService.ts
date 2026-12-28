import * as apid from '../../../api';

export default interface IAiAssistService {
    preview(option: apid.AiAssistOption): Promise<apid.AiAssistPreview>;
    run(option: apid.AiAssistPreviewOption): Promise<apid.AiAssistRunResult>;
    search(option: unknown): Promise<apid.AiAssistSearchResult>;
}
