import IVideoFileDB from '../db/IVideoFileDB';
import { withLocalVideoReference } from '../operator/storage/LocalRecordingReference';
import { acquireRecordingReference } from '../service/RecordingReferenceScope';

// ServiceExecutorで初期化する。IPC障害時にローカル台帳へfallbackしない。
let serviceMode = false;
export function setVideoAnalysisServiceMode(value: boolean): void {
    serviceMode = value;
}

export async function withVideoAnalysisReference<T>(
    db: IVideoFileDB,
    videoFileId: number,
    operation: () => Promise<T>,
): Promise<T> {
    if (!serviceMode) return withLocalVideoReference(db, videoFileId, operation);
    const release = await acquireRecordingReference(videoFileId);
    try {
        return await operation();
    } finally {
        await release();
    }
}
