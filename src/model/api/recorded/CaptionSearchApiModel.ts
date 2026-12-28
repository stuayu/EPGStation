import * as apid from '../../../../api';
import { injectable } from 'inversify';
import { searchCaptionCues } from '../../recorded/caption/CaptionIndexDB';

export interface CaptionSearchOption {
    keyword: string;
    recordedId?: apid.RecordedId;
    limit?: number;
}

@injectable()
export default class CaptionSearchApiModel {
    public search(option: CaptionSearchOption): apid.CaptionSearchResult[] {
        const limit = Math.max(1, Math.min(option.limit ?? 100, 500));
        return searchCaptionCues(option.keyword, { recordedId: option.recordedId, limit });
    }
}
