import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import IConfigFile from '../../IConfigFile';
import IRecordedDB from '../../db/IRecordedDB';
import {
    RecoveryEvidence,
    matchesRecoveryIdentity,
    parseRecoveryEvidence,
    recoveryPath,
} from './StorageRecoveryEvidence';
import { resolveStorageDirectory, validStorageMarker } from './StorageMountGuard';
import { recordingFileReferences } from './RecordingFileReferences';

export type ReclaimReviewMode = 'retained' | 'missing';
export function reviewSelection(config: IConfigFile): { id: number; sha256: string; mode: ReclaimReviewMode } | null {
    const r = config.recording;
    if (
        r?.storageRepublishEnabled === true ||
        r?.storageReclaimEnabled !== false ||
        (r.storageReclaimReviewMode !== 'retained' && r.storageReclaimReviewMode !== 'missing') ||
        typeof r.storageReclaimReceiptId !== 'number' ||
        !Number.isSafeInteger(r.storageReclaimReceiptId) ||
        r.storageReclaimReceiptId <= 0 ||
        r.storageReclaimReceiptId > 2147483647 ||
        typeof r.storageReclaimSha256 !== 'string' ||
        !/^[0-9a-f]{64}$/.test(r.storageReclaimSha256)
    )
        return null;
    return { id: r.storageReclaimReceiptId, sha256: r.storageReclaimSha256, mode: r.storageReclaimReviewMode };
}

/** 読取専用。正常なマウントと既存の親ディレクトリを照合し、単なるENOENTを削除完了とみなさない。 */
async function locate(
    config: IConfigFile,
    loc: RecoveryEvidence['source'],
): Promise<{ file: string; validate: () => Promise<void> }> {
    const dir = resolveStorageDirectory(config, loc.name);
    if (!dir || !validStorageMarker(loc.marker) || dir.mountMarker !== loc.marker)
        throw new Error('StorageRecoveryReviewMountUnknown');
    const file = recoveryPath(loc.root, loc.relativePath);
    const parent = path.dirname(file);
    if (file === path.join(loc.root, loc.marker!)) throw new Error('StorageRecoveryReviewMarkerPath');
    const initialRoot = await fs.promises.stat(dir.path);
    const initialParent = await fs.promises.lstat(parent);
    const initialMarker = await fs.promises.lstat(path.join(loc.root, loc.marker!));
    const validate = async (): Promise<void> => {
        if ((await fs.promises.realpath(dir.path)) !== loc.root || (await fs.promises.realpath(parent)) !== parent)
            throw new Error('StorageRecoveryReviewMountUnknown');
        const [root, p, marker] = await Promise.all([
            fs.promises.stat(dir.path),
            fs.promises.lstat(parent),
            fs.promises.lstat(path.join(loc.root, loc.marker!)),
        ]);
        if (
            !root.isDirectory() ||
            !p.isDirectory() ||
            !marker.isFile() ||
            String(root.dev) !== loc.identity.dev ||
            p.dev !== root.dev ||
            marker.dev !== root.dev ||
            root.dev !== initialRoot.dev ||
            root.ino !== initialRoot.ino ||
            p.dev !== initialParent.dev ||
            p.ino !== initialParent.ino ||
            marker.dev !== initialMarker.dev ||
            marker.ino !== initialMarker.ino ||
            (String(marker.dev) === loc.identity.dev && String(marker.ino) === loc.identity.ino)
        )
            throw new Error('StorageRecoveryReviewMountUnknown');
    };
    await validate();
    return { file, validate };
}

/** 証跡のサイズを越えて成長し続けるファイルを読み続けない。 */
async function digestExact(handle: fs.promises.FileHandle, size: number, check: () => Promise<void>): Promise<string> {
    const hash = createHash('sha256');
    const buffer = Buffer.allocUnsafe(Math.min(size, 1024 * 1024));
    let offset = 0;
    let nextCheck = Date.now() + 1000;
    while (offset < size) {
        if (Date.now() >= nextCheck) {
            await check();
            nextCheck = Date.now() + 1000;
        }
        const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, size - offset), offset);
        if (bytesRead === 0) throw new Error('StorageRecoveryReviewSizeChanged');
        hash.update(buffer.subarray(0, bytesRead));
        offset += bytesRead;
    }
    if ((await handle.read(buffer, 0, 1, offset)).bytesRead !== 0) throw new Error('StorageRecoveryReviewSizeChanged');
    return hash.digest('hex');
}

async function verifyPresent(
    loc: RecoveryEvidence['source'],
    expected: string,
    location: Awaited<ReturnType<typeof locate>>,
    checkActivity: () => Promise<void>,
): Promise<() => Promise<void>> {
    const { file, validate } = location;
    const check = async (): Promise<void> => {
        await validate();
        if (
            !matchesRecoveryIdentity(await fs.promises.lstat(file), loc.identity) ||
            (await fs.promises.realpath(file)) !== file
        )
            throw new Error('StorageRecoveryReviewFileChanged');
    };
    await check();
    const handle = await fs.promises.open(
        file,
        fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK,
    );
    try {
        if (
            !matchesRecoveryIdentity(await handle.stat(), loc.identity) ||
            (await digestExact(handle, loc.identity.size, checkActivity)) !== expected ||
            !matchesRecoveryIdentity(await handle.stat(), loc.identity)
        )
            throw new Error('StorageRecoveryReviewDigestChanged');
        await check();
    } finally {
        await handle.close();
    }
    return check;
}

async function verifyMissing(location: Awaited<ReturnType<typeof locate>>): Promise<void> {
    await location.validate();
    try {
        await fs.promises.lstat(location.file);
    } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
        await location.validate();
        return;
    }
    throw new Error('StorageRecoveryReviewSourcePresent');
}

/** Explicit terminal observation; no filesystem mutation or transition back to deletion eligibility. */
export async function reviewInterruptedReclaim(
    records: IRecordedDB,
    getConfig: () => IConfigFile,
    isIdle: () => Promise<boolean>,
): Promise<boolean> {
    const config = getConfig();
    const selection = reviewSelection(config);
    if (selection === null || process.platform === 'win32') return false;
    const release = recordingFileReferences.tryExclusive();
    if (release === null) return false;
    try {
        const fingerprint = (c: IConfigFile): string =>
            JSON.stringify([reviewSelection(c), c.recordedTmp, c.recording?.storageTmpMountMarker, c.recorded]);
        const initial = fingerprint(config);
        const check = async (): Promise<void> => {
            if (fingerprint(getConfig()) !== initial || !(await isIdle()) || fingerprint(getConfig()) !== initial)
                throw new Error('StorageRecoveryReviewDeferred');
        };
        await check();
        const receipt = await records.findStorageRecoveryReceipt(selection.id);
        if (
            !receipt ||
            receipt.id !== selection.id ||
            receipt.reclaimState !== 'reclaiming' ||
            receipt.reclaimStartedAt === null ||
            receipt.reclaimedAt !== null ||
            receipt.reviewedAt !== null
        )
            return false;
        const evidence = parseRecoveryEvidence(receipt.evidenceJson);
        if (
            receipt.recordedId !== evidence.recordedId ||
            receipt.videoFileId !== evidence.videoFileId ||
            Number(receipt.verifiedAt) !== evidence.verifiedAt ||
            evidence.sha256 !== selection.sha256 ||
            !Number.isSafeInteger(Number(receipt.reclaimStartedAt)) ||
            Number(receipt.reclaimStartedAt) < evidence.verifiedAt
        )
            throw new Error('StorageRecoveryReviewEvidenceMismatch');
        const source = await locate(config, evidence.source);
        const destination = await locate(config, evidence.destination);
        const checkDestination = await verifyPresent(evidence.destination, evidence.sha256, destination, check);
        const checkSource =
            selection.mode === 'retained'
                ? await verifyPresent(evidence.source, evidence.sha256, source, check)
                : () => verifyMissing(source);
        await check();
        await checkDestination();
        await checkSource();
        await checkDestination();
        await check();
        await records.reviewStorageRecoveryReclaim(receipt, selection.mode, Date.now());
        return true;
    } finally {
        release();
    }
}
