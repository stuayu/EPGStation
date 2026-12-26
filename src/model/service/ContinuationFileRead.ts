import * as fs from 'node:fs';
import * as path from 'node:path';
import type * as express from 'express';
import IConfigFile from '../IConfigFile';
import IRecordedDB from '../db/IRecordedDB';
import IRecordingSessionDB from '../db/IRecordingSessionDB';
import {
    parseContinuationPlan,
    parseContinuationIdentity,
    continuationFileName,
    continuationOrdinal,
} from '../operator/recording/RecordingContinuationPlan';
import { inspectRecordingContinuation } from '../operator/recording/RecordingContinuationInspection';
import { resolveStorageDirectory, validStorageMarker } from '../operator/storage/StorageMountGuard';
import { parseByteRangeHeader } from '../../util/HttpRangeUtil';
import { attachFileStreamLifecycle, responseError } from './api';

export interface ContinuationFileReadDependencies {
    config: () => IConfigFile;
    sessions: IRecordingSessionDB;
    records: IRecordedDB;
    acquire: (videoFileId: number) => Promise<() => Promise<void>>;
    prepareTimeoutMs?: number;
}

export interface ContinuationReadResources {
    handle?: fs.promises.FileHandle;
    release?: () => Promise<void>;
}

export interface VerifiedContinuationMetadata {
    recordedId: number;
    videoFileId: number;
    size: number;
    assertUnchanged: () => Promise<void>;
}

/** Shared slot for HTTP or isolated verified sequence. Never certify a failed fd close. */
let activeRequests = 0;
export function reserveContinuationReadSlot(): () => void {
    if (activeRequests >= 16) throw new Error('ContinuationReadBusy');
    activeRequests++;
    let released = false;
    return () => {
        if (!released) {
            released = true;
            activeRequests--;
        }
    };
}

export async function disposeContinuationReadResources(
    resources: ContinuationReadResources,
    releaseSlot: () => void,
): Promise<void> {
    if (resources.handle !== undefined) {
        await resources.handle.close();
        resources.handle = undefined;
    }
    try {
        if (resources.release !== undefined) {
            await resources.release();
            resources.release = undefined;
        }
    } finally {
        releaseSlot();
    }
}

/** Exact existing HTTP verification, now shared with the isolated sequence owner.
 * Caller holds a slot and MUST dispose resources even on error/cancellation. */
export async function verifyContinuationOpen(
    sessionId: number,
    segmentNo: number,
    deps: ContinuationFileReadDependencies,
    cancelled: () => boolean,
    resources: ContinuationReadResources,
): Promise<VerifiedContinuationMetadata | null> {
    if (
        !Number.isSafeInteger(sessionId) ||
        sessionId <= 0 ||
        !Number.isInteger(segmentNo) ||
        segmentNo < 1 ||
        segmentNo > 8
    )
        throw new Error('InvalidContinuationReadId');
    const primaryRead = segmentNo === 1;
    const indexOrdinal = primaryRead ? 2 : segmentNo;
    const config = deps.config();
    if (config.recording?.storageContinuationReadEnabled !== true || process.platform === 'win32')
        throw new Error('ContinuationReadDisabled');
    // DB-only lookup before acquiring. Never touch a filesystem path until Operator resolves the primary owner's reference.
    const preliminarySession = await deps.sessions.findById(sessionId);
    if (cancelled()) return null;
    if (!preliminarySession || preliminarySession.recordedId == null) throw new Error('ContinuationReadNotFound');
    const preliminaryRows = await deps.records.findRecordingContinuations(preliminarySession.recordedId, sessionId);
    if (cancelled()) return null;
    const preliminaryRow = preliminaryRows.find(r => r.segmentNo === indexOrdinal);
    if (!preliminaryRow) throw new Error('ContinuationReadNotFound');
    const preliminaryPlan = parseContinuationPlan(preliminaryRow.planJson);
    if (
        preliminaryPlan.recordedId !== preliminarySession.recordedId ||
        preliminaryPlan.sessionId !== sessionId ||
        preliminaryPlan.reserveId !== preliminarySession.reserveId ||
        continuationOrdinal(preliminaryPlan) !== indexOrdinal
    )
        throw new Error('ContinuationReadUnconfirmed');
    const preliminaryFingerprint = JSON.stringify([
        preliminaryRow.planJson,
        preliminaryRow.identityJson,
        preliminaryRow.observedSize,
    ]);
    const preliminaryRecordedId = preliminarySession.recordedId;
    if (cancelled()) return null;
    resources.release = await deps.acquire(preliminaryPlan.videoFileId);
    if (cancelled()) return null;
    const session = await deps.sessions.findById(sessionId);
    if (cancelled()) return null;
    if (
        !session ||
        session.id !== sessionId ||
        session.recordedId !== preliminaryRecordedId ||
        session.state !== 'FINISHED' ||
        session.endReason !== 'storage-segmented'
    )
        throw new Error('ContinuationReadUnconfirmed');
    const recorded = await deps.records.findId(session.recordedId);
    if (cancelled()) return null;
    if (!recorded || recorded.isRecording !== false || recorded.endReason !== 'storage-segmented')
        throw new Error('ContinuationReadUnconfirmed');
    const rows = await deps.records.findRecordingContinuations(session.recordedId, sessionId);
    if (cancelled()) return null;
    const row = rows.find(r => r.segmentNo === indexOrdinal);
    if (
        !row ||
        (!primaryRead && row.state !== 'closed') ||
        !['planned', 'opened', 'closed'].includes(row.state) ||
        JSON.stringify([row.planJson, row.identityJson, row.observedSize]) !== preliminaryFingerprint
    )
        throw new Error('ContinuationReadUnconfirmed');
    const plan = parseContinuationPlan(row.planJson);
    if (plan.videoFileId !== preliminaryPlan.videoFileId) throw new Error('ContinuationReadUnconfirmed');
    const primary = recorded.videoFiles?.find(
        v => v.id === plan.videoFileId && v.recordedId === recorded.id && v.type === 'ts' && v.isExternalFile === false,
    );
    if (
        row.recordedId !== recorded.id ||
        row.sessionId !== session.id ||
        plan.recordedId !== recorded.id ||
        plan.sessionId !== session.id ||
        plan.reserveId !== session.reserveId ||
        continuationOrdinal(plan) !== indexOrdinal ||
        !primary
    )
        throw new Error('ContinuationReadUnconfirmed');
    // Segment 1 is a possibly incomplete primary file, never a "closed" continuation.
    // The persisted first plan supplies its device/inode; its DB size must match the actual file.
    const identity = primaryRead
        ? { device: plan.primaryDevice, inode: plan.primaryInode }
        : parseContinuationIdentity(row.identityJson ?? '');
    const size = Number(primaryRead ? primary.size : row.observedSize);
    if (
        identity.device === undefined ||
        identity.inode === undefined ||
        (!primaryRead && identity.device !== plan.rootDevice) ||
        !Number.isSafeInteger(size) ||
        size <= 0 ||
        size % 188 !== 0
    )
        throw new Error('ContinuationReadUnconfirmed');
    let rootPath = plan.root;
    let rootInode = plan.rootInode;
    const directoryName = primaryRead ? primary.parentDirectoryName : plan.destinationName;
    const originalDir = resolveStorageDirectory(config, directoryName);
    const expectedMarker = primaryRead ? originalDir?.mountMarker : plan.marker;
    if (!originalDir || !validStorageMarker(expectedMarker) || originalDir.mountMarker !== expectedMarker)
        throw new Error('ContinuationReadUnconfirmed');
    let file: string;
    if (primaryRead) {
        rootPath = await fs.promises.realpath(originalDir.path);
        if (cancelled()) return null;
        const rootStat = await fs.promises.stat(rootPath);
        if (!rootStat.isDirectory() || rootStat.dev !== identity.device) throw new Error('ContinuationReadUnconfirmed');
        rootInode = rootStat.ino;
        if (typeof primary.filePath !== 'string' || path.isAbsolute(primary.filePath))
            throw new Error('ContinuationReadUnconfirmed');
        file = path.resolve(rootPath, primary.filePath);
        const relative = path.relative(rootPath, file);
        if (
            !relative ||
            relative === '..' ||
            relative.startsWith('..' + path.sep) ||
            path.isAbsolute(relative) ||
            file === path.join(rootPath, expectedMarker!)
        )
            throw new Error('ContinuationReadUnconfirmed');
    } else {
        if ((await inspectRecordingContinuation(row, config, config.recording?.storageProbeTimeoutMs)) !== 'present')
            throw new Error('ContinuationReadUnconfirmed');
        file = path.join(plan.root, plan.folder, continuationFileName(plan));
    }
    if (cancelled()) return null;
    const before = await fs.promises.lstat(file);
    if (
        !before.isFile() ||
        before.dev !== identity.device ||
        before.ino !== identity.inode ||
        before.size !== size ||
        (await fs.promises.realpath(file)) !== file
    )
        throw new Error('ContinuationReadUnconfirmed');
    if (cancelled()) return null;
    const handle = await fs.promises.open(
        file,
        fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK,
    );
    resources.handle = handle;
    if (cancelled()) return null;
    const opened = await handle.stat();
    if (cancelled()) return null;
    const matches = (stat: fs.Stats): boolean =>
        stat.isFile() &&
        stat.dev === identity.device &&
        stat.ino === identity.inode &&
        stat.size === size &&
        stat.mtimeMs === before.mtimeMs &&
        stat.ctimeMs === before.ctimeMs;
    const current = deps.config();
    const dir = resolveStorageDirectory(current, directoryName);
    if (
        current.recording?.storageContinuationReadEnabled !== true ||
        !dir ||
        dir.mountMarker !== expectedMarker ||
        !matches(before) ||
        !matches(opened) ||
        (await fs.promises.realpath(file)) !== file ||
        (await fs.promises.realpath(dir.path)) !== rootPath
    )
        throw new Error('ContinuationReadUnconfirmed');
    if (cancelled()) return null;
    const [root, marker, latest] = await Promise.all([
        fs.promises.stat(dir.path),
        fs.promises.lstat(path.join(rootPath, expectedMarker!)),
        fs.promises.lstat(file),
    ]);
    if (
        !root.isDirectory() ||
        root.dev !== identity.device ||
        root.ino !== rootInode ||
        !marker.isFile() ||
        marker.dev !== root.dev ||
        marker.ino === identity.inode ||
        !matches(latest) ||
        !matches(await handle.stat())
    )
        throw new Error('ContinuationReadUnconfirmed');
    if (cancelled()) return null;
    const finalConfig = deps.config();
    const finalDir = resolveStorageDirectory(finalConfig, directoryName);
    if (
        finalConfig.recording?.storageContinuationReadEnabled !== true ||
        !finalDir ||
        finalDir.path !== dir.path ||
        finalDir.mountMarker !== expectedMarker
    )
        throw new Error('ContinuationReadUnconfirmed');
    return {
        recordedId: recorded.id,
        videoFileId: plan.videoFileId,
        size,
        assertUnchanged: async () => {
            const currentConfig = deps.config(),
                currentDir = resolveStorageDirectory(currentConfig, directoryName);
            if (
                currentConfig.recording?.storageContinuationReadEnabled !== true ||
                !currentDir ||
                currentDir.path !== dir.path ||
                currentDir.mountMarker !== expectedMarker ||
                !matches(await handle.stat()) ||
                (await fs.promises.realpath(file)) !== file ||
                !matches(await fs.promises.lstat(file)) ||
                (await fs.promises.realpath(currentDir.path)) !== rootPath
            )
                throw new Error('ContinuationReadUnconfirmed');
            const latestRoot = await fs.promises.stat(currentDir.path);
            const latestMarker = await fs.promises.lstat(path.join(rootPath, expectedMarker!));
            if (
                !latestRoot.isDirectory() ||
                latestRoot.dev !== identity.device ||
                latestRoot.ino !== rootInode ||
                !latestMarker.isFile() ||
                latestMarker.dev !== latestRoot.dev ||
                latestMarker.ino === identity.inode
            )
                throw new Error('ContinuationReadUnconfirmed');
        },
    };
}

/** Bind the fragment to its primary video owner. Keep the recording reference until actual fd closes. */
export async function serveContinuationFile(
    req: express.Request,
    res: express.Response,
    sessionId: number,
    segmentNo: number,
    download: boolean,
    deps: ContinuationFileReadDependencies,
): Promise<void> {
    if (
        !Number.isSafeInteger(sessionId) ||
        sessionId <= 0 ||
        !Number.isInteger(segmentNo) ||
        segmentNo < 1 ||
        segmentNo > 8
    )
        throw new Error('InvalidContinuationReadId');
    const config = deps.config();
    if (config.recording?.storageContinuationReadEnabled !== true || process.platform === 'win32')
        throw new Error('ContinuationReadDisabled');
    const releaseSlot = reserveContinuationReadSlot();
    let expired = false;
    const cancelled = (): boolean => expired || req.aborted || res.destroyed || res.writableEnded;
    const prepareTimer = setTimeout(() => {
        if (cancelled()) return;
        expired = true;
        responseContinuationReadError(res, 'ContinuationReadBusy');
    }, deps.prepareTimeoutMs ?? 30000);
    prepareTimer.unref();
    const resources: ContinuationReadResources = {};
    try {
        const verified = await verifyContinuationOpen(sessionId, segmentNo, deps, cancelled, resources);
        if (verified === null || cancelled()) return;
        const { recordedId, size } = verified;
        const handle = resources.handle!;
        clearTimeout(prepareTimer);
        const range = parseByteRangeHeader(req.headers.range, size);
        res.set('Cache-Control', 'no-store');
        res.set('Accept-Ranges', 'bytes');
        if (range.kind === 'unsatisfiable') {
            res.set('Content-Range', 'bytes */' + size);
            res.status(416).end();
            return;
        }
        const start = range.kind === 'valid' ? range.range.start : 0;
        const end = range.kind === 'valid' ? range.range.end : size - 1;
        res.set('Content-Type', download ? 'application/octet-stream' : 'video/mp2t');
        res.set('Content-Length', String(end - start + 1));
        if (download)
            res.set('Content-Disposition', `attachment; filename="recording-${recordedId}-segment-${segmentNo}.ts"`);
        if (range.kind === 'valid') res.set('Content-Range', `bytes ${start}-${end}/${size}`);
        res.status(range.kind === 'valid' ? 206 : 200);
        if (req.method === 'HEAD') {
            res.end();
            return;
        }
        const stream = handle.createReadStream({ start, end, autoClose: true });
        const closed = new Promise<void>(resolve => stream.once('close', resolve));
        // The stream owns the same descriptor, never reopen a path after validation.
        resources.handle = undefined;
        stream.once('error', () => {
            if (!res.destroyed) res.destroy();
        });
        let idleTimer: NodeJS.Timeout | undefined;
        const armIdle = (): void => {
            if (idleTimer !== undefined) clearTimeout(idleTimer);
            idleTimer = setTimeout(() => {
                stream.destroy(new Error('ContinuationReadIdleTimeout'));
                if (!res.destroyed) res.destroy();
            }, 60000);
            idleTimer.unref();
        };
        stream.on('data', armIdle);
        stream.once('close', () => {
            if (idleTimer !== undefined) clearTimeout(idleTimer);
            stream.removeListener('data', armIdle);
        });
        armIdle();
        attachFileStreamLifecycle(stream, res, req);
        try {
            if (req.aborted || res.destroyed) stream.destroy();
            else stream.pipe(res);
        } finally {
            if (res.destroyed) stream.destroy();
            await closed;
        }
    } finally {
        clearTimeout(prepareTimer);
        // If closing a descriptor fails, do not certify it as released. IPC owner exit
        // is the remaining recovery boundary; retain the request slot conservatively.
        await disposeContinuationReadResources(resources, releaseSlot);
    }
}

export function responseContinuationReadError(res: express.Response, message: string): void {
    if (res.destroyed || res.writableEnded) return;
    if (res.headersSent) {
        res.destroy();
        return;
    }
    res.removeHeader('Content-Length');
    res.removeHeader('Content-Range');
    res.removeHeader('Content-Disposition');
    res.set('Cache-Control', 'no-store');
    if (message === 'ContinuationReadNotFound') responseError(res, { code: 404, message });
    else if (message === 'InvalidContinuationReadId') responseError(res, { code: 400, message });
    else if (message === 'ContinuationReadBusy') responseError(res, { code: 503, message });
    else if (message === 'ContinuationReadDisabled' || message === 'RecordingFileReferenceBusy')
        responseError(res, { code: 409, message });
    else responseError(res, { code: 409, message: 'ContinuationReadUnconfirmed' });
}
