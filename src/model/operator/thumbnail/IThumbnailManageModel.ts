import * as apid from '../../../../api';

export default interface IThumbnailManageModel {
    /** 実行待ちまたは生成中のサムネイルがあるか返す */
    isBusy(): boolean;
    add(recordedId: apid.RecordedId, profile?: 'fast' | 'balanced' | 'quality'): void;
    /** Queue a serialized analysis task behind existing thumbnail jobs. */
    enqueueAnalysisJob<T>(job: () => Promise<T>): Promise<T>;
    /** Queue the low-priority scene tile for a completed local recording. */
    addSceneTile(recordedId: apid.RecordedId): void;
    /** Queue a scene tile and wait; false means the start guard closed or extraction was deferred. */
    addSceneTileAndWait(recordedId: apid.RecordedId, shouldStart?: () => Promise<boolean> | boolean): Promise<boolean>;
    delete(thumbnailId: apid.ThumbnailId): Promise<void>;
    regenerate(): Promise<void>;
    regenerateRecorded(recordedId: apid.RecordedId, profile?: 'fast' | 'balanced' | 'quality'): Promise<void>;
    replaceRecorded(
        recordedId: apid.RecordedId,
        videoFileId: apid.VideoFileId,
        profile?: 'fast' | 'balanced' | 'quality',
    ): Promise<void>;
    fileCleanup(): Promise<void>;
}
