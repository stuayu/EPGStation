import * as path from 'node:path';
import { validStorageMarker } from '../storage/StorageMountGuard';

export interface RecordingContinuationPlan {
    version: 1;
    recordedId: number;
    videoFileId: number;
    reserveId: number;
    sessionId: number;
    destinationName: string;
    root: string;
    rootDevice: number;
    rootInode: number;
    marker: string;
    folder: string;
    createdAt: number;
    segmentNo?: number;
    primaryDevice?: number;
    primaryInode?: number;
}
export const MAX_CONTINUATION_ORDINAL = 8;
export function continuationOrdinal(plan: RecordingContinuationPlan): number {
    return plan.segmentNo ?? 2;
}
export function continuationFileName(plan: RecordingContinuationPlan): string {
    return `segment-${String(continuationOrdinal(plan)).padStart(4, '0')}.ts`;
}
export interface ContinuationIdentity {
    device: number;
    inode: number;
}
const positive = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
export function parseContinuationPlan(json: string): RecordingContinuationPlan {
    if (typeof json !== 'string' || json.length > 16384) throw new Error('InvalidContinuationPlan');
    const p = JSON.parse(json) as RecordingContinuationPlan;
    if (
        !p ||
        p.version !== 1 ||
        ![p.recordedId, p.videoFileId, p.reserveId, p.sessionId, p.createdAt, p.rootDevice, p.rootInode].every(
            positive,
        ) ||
        (p.segmentNo !== undefined &&
            (!positive(p.segmentNo) || p.segmentNo < 2 || p.segmentNo > MAX_CONTINUATION_ORDINAL)) ||
        (p.primaryDevice !== undefined && (!positive(p.primaryDevice) || p.primaryDevice === p.rootDevice)) ||
        (p.primaryInode !== undefined && (!positive(p.primaryInode) || p.primaryDevice === undefined)) ||
        typeof p.destinationName !== 'string' ||
        !p.destinationName ||
        p.destinationName === 'tmp' ||
        typeof p.root !== 'string' ||
        !path.isAbsolute(p.root) ||
        path.resolve(p.root) !== p.root ||
        !validStorageMarker(p.marker) ||
        typeof p.folder !== 'string' ||
        !new RegExp(
            '^\\.epgstation-continuation-' +
                p.recordedId +
                '-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$',
        ).test(p.folder)
    )
        throw new Error('InvalidContinuationPlan');
    return p;
}
export function parseContinuationIdentity(json: string): ContinuationIdentity {
    const i = JSON.parse(json) as ContinuationIdentity;
    if (!i || !positive(i.device) || !positive(i.inode)) throw new Error('InvalidContinuationIdentity');
    return i;
}
