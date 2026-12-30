import { randomUUID } from 'node:crypto';
import IVideoFileDB from '../../db/IVideoFileDB';
import { recordingFileReferences } from './RecordingFileReferences';

/** Operator内の参照。読み込み処理の実終了まで保持する。 */
export async function withLocalRecordingReference<T>(
    recordedId: number | null,
    operation: () => Promise<T>,
    options: { advisory?: boolean } = {},
): Promise<T> {
    const owner = {};
    const token = randomUUID();
    if (!recordingFileReferences.acquire(owner, token, recordedId, options))
        throw new Error('RecordingFileReferenceBusy');
    try {
        return await operation();
    } finally {
        recordingFileReferences.releaseOwner(owner);
    }
}

export async function withLocalVideoReference<T>(
    db: IVideoFileDB,
    videoFileId: number,
    operation: () => Promise<T>,
): Promise<T> {
    const owner = {};
    const token = randomUUID();
    const acquired = await recordingFileReferences.acquireResolved(owner, token, async () => {
        const video = await db.findId(videoFileId);
        return video?.isExternalFile === true ? null : (video?.recordedId ?? null);
    });
    if (!acquired) throw new Error('RecordingFileReferenceBusy');
    try {
        return await operation();
    } finally {
        recordingFileReferences.releaseOwner(owner);
    }
}
