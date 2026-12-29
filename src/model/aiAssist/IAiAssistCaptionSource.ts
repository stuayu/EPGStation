import * as apid from '../../../api';

export default interface IAiAssistCaptionSource {
    sample(recordedId: apid.RecordedId, maxChars: number, maxCues: number): Array<{ positionMs: number; text: string }>;
}
