import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import {
    RecoveryEvidence,
    identityOf,
    recoveryDigest,
    matchesRecoveryIdentity,
    parseRecoveryEvidence,
    recoveryPath,
} from './StorageRecoveryEvidence';
import StorageRecoveryReceipt from '../../../db/entities/StorageRecoveryReceipt';
import Recorded from '../../../db/entities/Recorded';
import VideoFile from '../../../db/entities/VideoFile';
import { RecordedDirInfo } from '../../IConfigFile';
import { assertStorageMount } from './StorageMountGuard';
import { acquireRecordingCapacity, assertCapacityLeaseFile, CapacityLease } from '../recording/RecordingCapacityLease';

export const PENDING_PUBLICATION = 'storage-publish-failed';
export const RECOVERED_PUBLICATION = 'storage-publish-recovered';

export function pendingPublicationFile(recorded: Recorded): VideoFile | null {
    if (
        recorded.isRecording !== false ||
        recorded.endReason !== PENDING_PUBLICATION ||
        !['completed', 'partial'].includes(recorded.recordingStatus ?? '') ||
        recorded.videoFiles?.length !== 1
    )
        return null;
    const file = recorded.videoFiles[0];
    return file.parentDirectoryName === 'tmp' && file.type === 'ts' && file.isExternalFile === false ? file : null;
}

function sameFile(a: fs.Stats, b: fs.Stats): boolean {
    return (
        a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs
    );
}

/** Copy exclusively created destination from the already verified FD, not a
 * re-opened source path. Never write an existing candidate. */
async function copyAndDigest(
    input: fs.promises.FileHandle,
    output: fs.promises.FileHandle,
    size: number,
    assertActive?: () => Promise<void>,
): Promise<string> {
    const hash = createHash('sha256');
    const buffer = Buffer.allocUnsafe(Math.min(size, 1024 * 1024));
    let offset = 0,
        checkedAt = -Infinity;
    while (offset < size) {
        if (assertActive && performance.now() - checkedAt >= 1000) {
            await assertActive();
            checkedAt = performance.now();
        }
        const { bytesRead } = await input.read(buffer, 0, Math.min(buffer.length, size - offset), offset);
        if (bytesRead === 0) throw new Error('RecoverySourceChanged');
        hash.update(buffer.subarray(0, bytesRead));
        let written = 0;
        while (written < bytesRead) {
            const { bytesWritten } = await output.write(buffer, written, bytesRead - written, offset + written);
            if (bytesWritten === 0) throw new Error('RecoveryWriteNoProgress');
            written += bytesWritten;
        }
        offset += bytesRead;
    }
    if ((await input.read(buffer, 0, 1, offset)).bytesRead !== 0) throw new Error('RecoverySourceChanged');
    return hash.digest('hex');
}
interface RetainedRecoveryRequest {
    receipt: StorageRecoveryReceipt;
    receiptId: number;
    sha256: string;
    destinationDirectoryName: string;
    assertActive?: () => Promise<void>;
}

/** 復旧時は原本を消さない。既存候補は完全一致した場合だけ再利用する。 */
export async function recoverPublication(
    sourceDir: RecordedDirInfo,
    destinationDir: RecordedDirInfo,
    recordedId: number,
    file: VideoFile,
    commit: (filePath: string, size: number, evidence: RecoveryEvidence) => Promise<void>,
    timeoutMs: number,
    capacityFloor?: number,
    retained?: RetainedRecoveryRequest,
): Promise<void> {
    if (process.platform === 'win32') throw new Error('StorageRecoveryUnsupportedPlatform');
    if (!destinationDir.mountMarker) throw new Error('RecoveryDestinationMarkerRequired');
    if (!Number.isSafeInteger(recordedId) || recordedId <= 0 || !Number.isSafeInteger(file.id) || file.id <= 0)
        throw new Error('RecoveryInvalidId');
    await assertStorageMount(sourceDir, timeoutMs);
    await assertStorageMount(destinationDir, timeoutMs);
    const sourceRoot = await fs.promises.realpath(sourceDir.path);
    const destinationRoot = await fs.promises.realpath(destinationDir.path);
    if (sourceRoot === destinationRoot) throw new Error('RecoverySameDirectory');
    const source = path.resolve(sourceRoot, file.filePath);
    const relative = path.relative(sourceRoot, source);
    if (
        !relative ||
        relative === '..' ||
        relative.startsWith('..' + path.sep) ||
        path.isAbsolute(relative) ||
        (await fs.promises.realpath(source)) !== source
    )
        throw new Error('RecoveryUnsafeSourcePath');
    const extension = path.extname(file.filePath).toLowerCase();
    if (!['.ts', '.m2ts', '.mts'].includes(extension)) throw new Error('RecoveryUnsupportedExtension');
    const name = `recovered-${recordedId}-${file.id}${extension}`;
    const destination = path.join(destinationRoot, name);
    const before = await fs.promises.lstat(source);
    if (!before.isFile() || !Number.isSafeInteger(before.size) || before.size <= 0)
        throw new Error('RecoverySourceNotRegularFile');
    const retainedEvidence = retained === undefined ? null : parseRecoveryEvidence(retained.receipt.evidenceJson);
    if (retained !== undefined && retainedEvidence !== null) {
        const receipt = retained.receipt,
            proof = retainedEvidence;
        // SQL bigint drivers can return decimal strings; avoid coercing arbitrary truthy values.
        const verifiedAt: unknown = receipt.verifiedAt;
        const validTime =
            typeof verifiedAt === 'number' || (typeof verifiedAt === 'string' && /^[1-9]\d*$/.test(verifiedAt));
        if (
            !Number.isSafeInteger(retained.receiptId) ||
            retained.receiptId <= 0 ||
            receipt.id !== retained.receiptId ||
            receipt.recordedId !== recordedId ||
            receipt.videoFileId !== file.id ||
            proof.recordedId !== recordedId ||
            proof.videoFileId !== file.id ||
            !validTime ||
            Number(verifiedAt) !== proof.verifiedAt ||
            receipt.reclaimState !== 'retained' ||
            receipt.reclaimStartedAt !== null ||
            receipt.reclaimedAt !== null ||
            receipt.reviewedAt !== null ||
            retained.sha256 !== proof.sha256
        )
            throw new Error('RecoveryReceiptMismatch');
        if (
            retained.destinationDirectoryName !== destinationDir.name ||
            destinationDir.name === 'tmp' ||
            destinationDir.name === proof.destination.name ||
            destinationRoot === proof.destination.root
        )
            throw new Error('RecoveryAlternateDestinationRequired');
        if (
            sourceDir.name !== 'tmp' ||
            !sourceDir.mountMarker ||
            sourceDir.mountMarker !== proof.source.marker ||
            sourceRoot !== proof.source.root ||
            source !== recoveryPath(proof.source.root, proof.source.relativePath) ||
            !matchesRecoveryIdentity(before, proof.source.identity)
        )
            throw new Error('RecoveryOriginalMismatch');
    }
    const noFollow = fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK;
    const input = await fs.promises.open(source, fs.constants.O_RDONLY | noFollow);
    let lease: CapacityLease | null = null;
    try {
        if (!sameFile(before, await input.stat())) throw new Error('RecoverySourceChanged');
        await assertStorageMount(sourceDir, timeoutMs, input);
        await assertStorageMount(destinationDir, timeoutMs);
        if (
            retainedEvidence !== null &&
            (await recoveryDigest(input, before.size, retained?.assertActive)) !== retainedEvidence.sha256
        )
            throw new Error('RecoverySourceDigestChanged');
        if (!sameFile(before, await input.stat()) || !sameFile(before, await fs.promises.lstat(source)))
            throw new Error('RecoverySourceChanged');
        if (capacityFloor !== undefined)
            lease = await acquireRecordingCapacity(destinationDir.path, before.size, capacityFloor, timeoutMs);
        await retained?.assertActive?.();
        let output: fs.promises.FileHandle;
        let created = false;
        let initial: fs.Stats | undefined;
        try {
            output = await fs.promises.open(
                destination,
                fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_EXCL | noFollow,
                (before.mode & 0o777) | 0o600,
            );
            created = true;
        } catch (err) {
            if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
            if (retainedEvidence !== null) throw new Error('RecoveryDestinationConflict');
            initial = await fs.promises.lstat(destination);
            if (
                !initial.isFile() ||
                initial.size !== before.size ||
                (initial.dev === before.dev && initial.ino === before.ino)
            )
                throw new Error('RecoveryDestinationConflict');
            output = await fs.promises.open(destination, fs.constants.O_RDWR | noFollow);
        }
        try {
            const opened = await output.stat();
            if (
                !opened.isFile() ||
                (opened.dev === before.dev && opened.ino === before.ino) ||
                (created ? opened.size !== 0 : initial === undefined || !sameFile(initial, opened)) ||
                !sameFile(opened, await fs.promises.lstat(destination)) ||
                (await fs.promises.realpath(destinationDir.path)) !== destinationRoot ||
                (await fs.promises.realpath(destination)) !== destination
            )
                throw new Error('RecoveryDestinationChanged');
            await assertStorageMount(destinationDir, timeoutMs, output);
            if (lease !== null) await assertCapacityLeaseFile(lease, output);
            const sha256 = created
                ? await copyAndDigest(input, output, before.size, retained?.assertActive)
                : await recoveryDigest(input, before.size);
            if (retainedEvidence !== null && sha256 !== retainedEvidence.sha256)
                throw new Error('RecoverySourceDigestChanged');
            const targetStat = await output.stat();
            if (
                !targetStat.isFile() ||
                targetStat.size !== before.size ||
                targetStat.dev !== opened.dev ||
                targetStat.ino !== opened.ino ||
                (!created && !sameFile(opened, targetStat)) ||
                sha256 !== (await recoveryDigest(output, before.size, retained?.assertActive))
            )
                throw new Error('RecoveryDestinationConflict');
            await output.sync();
            if (created) {
                const dir = await fs.promises.open(destinationRoot, 'r');
                try {
                    await dir.sync();
                } finally {
                    await dir.close();
                }
            }
            if (
                !sameFile(before, await input.stat()) ||
                !sameFile(before, await fs.promises.lstat(source)) ||
                !sameFile(targetStat, await output.stat()) ||
                !sameFile(targetStat, await fs.promises.lstat(destination)) ||
                (await fs.promises.realpath(sourceDir.path)) !== sourceRoot ||
                (await fs.promises.realpath(destinationDir.path)) !== destinationRoot ||
                (await fs.promises.realpath(source)) !== source ||
                (await fs.promises.realpath(destination)) !== destination
            )
                throw new Error('RecoveryFileChanged');
            await assertStorageMount(sourceDir, timeoutMs, input);
            await assertStorageMount(destinationDir, timeoutMs, output);
            if (lease !== null) await assertCapacityLeaseFile(lease, output);
            await commit(name, before.size, {
                version: 1,
                recordedId,
                videoFileId: file.id,
                verifiedAt: Date.now(),
                sha256,
                size: before.size,
                source: {
                    name: sourceDir.name,
                    root: sourceRoot,
                    relativePath: relative,
                    marker: sourceDir.mountMarker || null,
                    identity: identityOf(before),
                },
                destination: {
                    name: destinationDir.name,
                    root: destinationRoot,
                    relativePath: name,
                    marker: destinationDir.mountMarker || null,
                    identity: identityOf(targetStat),
                },
            });
        } finally {
            await output.close();
        }
    } finally {
        try {
            await input.close();
        } finally {
            lease?.release();
        }
    }
}

/** R05 pre-publication foundation; caller must hold exclusive recording reference
 * and commit current video path plus immutable receipt history atomically.
 * No runtime caller until that transaction and config gate are implemented. */
export async function recoverRetainedOriginalToAlternative(
    sourceDir: RecordedDirInfo,
    destinationDir: RecordedDirInfo,
    receipt: StorageRecoveryReceipt,
    receiptId: number,
    sha256: string,
    destinationDirectoryName: string,
    commit: (filePath: string, size: number, evidence: RecoveryEvidence) => Promise<void>,
    timeoutMs: number,
    capacityFloor?: number,
    assertActive?: () => Promise<void>,
): Promise<void> {
    if (process.platform === 'win32') throw new Error('StorageRecoveryUnsupportedPlatform');
    const proof = parseRecoveryEvidence(receipt.evidenceJson);
    const file = Object.assign(new VideoFile(), {
        id: proof.videoFileId,
        recordedId: proof.recordedId,
        parentDirectoryName: 'tmp',
        type: 'ts',
        isExternalFile: false,
        filePath: proof.source.relativePath,
    });
    await recoverPublication(sourceDir, destinationDir, proof.recordedId, file, commit, timeoutMs, capacityFloor, {
        receipt,
        receiptId,
        sha256,
        destinationDirectoryName,
        assertActive,
    });
}
