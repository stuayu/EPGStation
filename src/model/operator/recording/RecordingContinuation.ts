import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { RecordedDirInfo } from '../../IConfigFile';
import { assertStorageMount } from '../storage/StorageMountGuard';
import { CapacityLease, assertCapacityLeaseFile } from './RecordingCapacityLease';
import { RecordingContinuationPlan, parseContinuationPlan, continuationFileName } from './RecordingContinuationPlan';

export const STORAGE_SEGMENTED = 'storage-segmented';
export interface ContinuationInfo {
    recordedId: number;
    videoFileId: number;
    reserveId: number;
    sessionId: number;
    primaryPath: string;
    primaryDevice: number;
    primaryInode?: number;
    primaryAcceptedBytes: number;
    failureCode: string;
    segmentNo?: number;
    previousPlan?: RecordingContinuationPlan;
}
export interface ContinuationFile {
    directory: string;
    filePath: string;
    handle: fs.promises.FileHandle;
    device: number;
    inode: number;
    plan: RecordingContinuationPlan;
}

async function syncDirectory(dir: string): Promise<void> {
    const handle = await fs.promises.open(dir, 'r');
    try {
        await handle.sync();
    } finally {
        await handle.close();
    }
}

async function writeManifest(file: string, data: object): Promise<void> {
    const handle = await fs.promises.open(file, 'wx', 0o600);
    try {
        await handle.writeFile(JSON.stringify(data, null, 2) + '\n', 'utf8');
        await handle.sync();
    } finally {
        await handle.close();
    }
}

/** 別filesystemの明示保存先。元ファイルは開き直さず、上書き・削除・結合を一切行わない。 */
export async function openRecordingContinuation(
    dir: RecordedDirInfo,
    info: ContinuationInfo,
    lease: CapacityLease,
    timeoutMs: number,
    persistPlan: (plan: RecordingContinuationPlan) => Promise<void>,
): Promise<ContinuationFile> {
    if (
        process.platform === 'win32' ||
        !dir.mountMarker ||
        ![info.recordedId, info.videoFileId, info.reserveId, info.primaryDevice].every(
            v => Number.isSafeInteger(v) && v > 0,
        ) ||
        !path.isAbsolute(info.primaryPath)
    )
        throw new Error('RecordingContinuationUnavailable');
    await assertStorageMount(dir, timeoutMs);
    const root = await fs.promises.realpath(dir.path);
    const stat = await fs.promises.stat(root);
    if (
        info.previousPlan &&
        (root !== info.previousPlan.root ||
            stat.dev !== info.previousPlan.rootDevice ||
            stat.ino !== info.previousPlan.rootInode ||
            dir.mountMarker !== info.previousPlan.marker ||
            dir.name !== info.previousPlan.destinationName)
    )
        throw new Error('RecordingContinuationDeviceChanged');
    if (!stat.isDirectory() || !Number.isSafeInteger(stat.dev) || stat.dev === info.primaryDevice)
        throw new Error('RecordingContinuationSameFilesystem');
    const plan = parseContinuationPlan(
        JSON.stringify({
            version: 1,
            recordedId: info.recordedId,
            videoFileId: info.videoFileId,
            reserveId: info.reserveId,
            sessionId: info.sessionId,
            destinationName: dir.name,
            root,
            rootDevice: stat.dev,
            rootInode: stat.ino,
            marker: dir.mountMarker,
            folder: `.epgstation-continuation-${info.recordedId}-${randomUUID()}`,
            createdAt: Date.now(),
            segmentNo: info.segmentNo ?? 2,
            primaryDevice: info.primaryDevice,
            primaryInode: info.primaryInode,
        }),
    );
    await persistPlan(plan);
    await assertStorageMount(dir, timeoutMs);
    const currentRoot = await fs.promises.stat(root);
    if ((await fs.promises.realpath(dir.path)) !== root || currentRoot.dev !== stat.dev || currentRoot.ino !== stat.ino)
        throw new Error('RecordingContinuationDeviceChanged');
    const folder = path.join(root, plan.folder);
    await fs.promises.mkdir(folder, { mode: 0o700 });
    await syncDirectory(root);
    const filePath = path.join(folder, continuationFileName(plan));
    await writeManifest(path.join(folder, 'manifest.json'), {
        version: 1,
        ...info,
        previousPlan: undefined,
        createdAt: Date.now(),
        destinationName: dir.name,
        destinationDevice: String(stat.dev),
        segment: continuationFileName(plan),
        coverage: 'partial',
        note: 'Independent continuation; primary may be incomplete. No automatic concatenation.',
    });
    await syncDirectory(folder);
    const handle = await fs.promises.open(filePath, 'wx', 0o600);
    try {
        await assertStorageMount(dir, timeoutMs, handle);
        await assertCapacityLeaseFile(lease, handle);
        const opened = await handle.stat();
        if (
            opened.dev !== stat.dev ||
            opened.dev === info.primaryDevice ||
            (await fs.promises.realpath(folder)) !== folder
        )
            throw new Error('RecordingContinuationDeviceChanged');
        await handle.sync();
        await syncDirectory(folder);
        return { directory: folder, filePath, handle, device: opened.dev, inode: opened.ino, plan };
    } catch (err) {
        try {
            await handle.close();
        } catch {
            throw new Error('RecordingContinuationCloseUnconfirmed');
        }
        throw err;
    }
}

export async function markContinuationFinished(file: ContinuationFile, bytesAccepted: number): Promise<void> {
    const stat = await fs.promises.lstat(file.filePath);
    if (
        !stat.isFile() ||
        stat.dev !== file.device ||
        stat.ino !== file.inode ||
        stat.size !== bytesAccepted ||
        bytesAccepted <= 0 ||
        bytesAccepted % 188 !== 0 ||
        (await fs.promises.realpath(file.filePath)) !== file.filePath
    )
        throw new Error('RecordingContinuationFileChanged');
    await writeManifest(path.join(file.directory, 'finished.json'), {
        version: 1,
        endedAt: Date.now(),
        bytesAccepted,
        observedFileSize: stat.size,
        coverage: 'partial',
        note: 'Observed size is not a completeness or content verification.',
    });
    await syncDirectory(file.directory);
}
