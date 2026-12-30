import { injectable } from 'inversify';
import * as apid from '../../../api';
import { sampleCaptionCues } from '../recorded/caption/CaptionIndexDB';
import IAiAssistCaptionSource from './IAiAssistCaptionSource';

@injectable()
export default class AiAssistCaptionSource implements IAiAssistCaptionSource {
    public sample(
        recordedId: apid.RecordedId,
        maxChars: number,
        maxCues: number,
    ): Array<{ positionMs: number; text: string }> {
        return sampleCaptionCues(recordedId, maxChars, maxCues);
    }
}
