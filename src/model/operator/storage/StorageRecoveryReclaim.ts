import * as fs from 'node:fs';
import * as path from 'node:path';
import StorageRecoveryReceipt from '../../../db/entities/StorageRecoveryReceipt';
import IRecordedDB from '../../db/IRecordedDB';
import IVideoFileDB from '../../db/IVideoFileDB';
import IConfigFile from '../../IConfigFile';
import { assertStorageMount, resolveStorageDirectory } from './StorageMountGuard';
import {
    parseRecoveryEvidence,
    recoveryPath,
    matchesRecoveryIdentity,
    recoveryDigest,
    RecoveryEvidence,
    parseRepublishHistories,
} from './StorageRecoveryEvidence';
import { recordingFileReferences } from './RecordingFileReferences';

const MIN_AGE_MS = 24 * 60 * 60 * 1000;
export function reclaimSelection(config: IConfigFile): { id: number; sha256: string } | null {
    const r = config.recording;
    if (
        r?.storageRepublishEnabled === true ||
        r?.storageReclaimEnabled !== true ||
        (r.storageReclaimReviewMode !== undefined && r.storageReclaimReviewMode !== 'none') ||
        typeof r.storageReclaimReceiptId !== 'number' ||
        !Number.isSafeInteger(r.storageReclaimReceiptId) ||
        r.storageReclaimReceiptId <= 0 ||
        r.storageReclaimReceiptId > 2147483647 ||
        typeof r.storageReclaimSha256 !== 'string' ||
        !/^[0-9a-f]{64}$/.test(r.storageReclaimSha256)
    )
        return null;
    return { id: r.storageReclaimReceiptId, sha256: r.storageReclaimSha256 };
}

/** 原本への別DB参照・別証跡を見逃さないための保守的な全件照合。状態不明も中止。 */
async function assertUnreferencedSource(
    db: IVideoFileDB,
    records: IRecordedDB,
    config: IConfigFile,
    receipt: StorageRecoveryReceipt,
    proof: RecoveryEvidence,
): Promise<void> {
    const source = recoveryPath(proof.source.root, proof.source.relativePath);
    const dest = recoveryPath(proof.destination.root, proof.destination.relativePath);
    const rows = await db.findAll();
    const current = rows.find(row => row.id === proof.videoFileId);
    if (
        !current ||
        current.recordedId !== proof.recordedId ||
        current.type !== 'ts' ||
        current.isExternalFile !== false ||
        current.parentDirectoryName !== proof.destination.name ||
        current.filePath !== proof.destination.relativePath ||
        Number(current.size) !== proof.size
    )
        throw new Error('StorageRecoveryReclaimDestinationChanged');
    for (const row of rows) {
        const dirs = [...config.recorded, ...(config.importDirs ?? [])];
        const matches = dirs.filter(dir => dir.name === row.parentDirectoryName);
        if (row.parentDirectoryName === 'tmp' && config.recordedTmp)
            matches.push({ name: 'tmp', path: config.recordedTmp });
        if (matches.length !== 1) throw new Error('StorageRecoveryReclaimUnknownReference');
        const base = await fs.promises.realpath(matches[0].path);
        const resolved = recoveryPath(base, row.filePath);
        const real = await fs.promises.realpath(resolved);
        const stat = await fs.promises.stat(real);
        if (!stat.isFile()) throw new Error('StorageRecoveryReclaimUnknownReference');
        if (
            real === source ||
            (String(stat.dev) === proof.source.identity.dev && String(stat.ino) === proof.source.identity.ino)
        )
            throw new Error('StorageRecoveryReclaimSourceReferenced');
        if (row.id === proof.videoFileId && real !== dest) throw new Error('StorageRecoveryReclaimDestinationChanged');
    }
    const receipts = await records.findStorageRecoveryReceipts();
    const evidenceSet = parseRepublishHistories(receipts, await records.findStorageRecoveryRepublishReceipts());
    for (const other of receipts) {
        if (other.id === receipt.id) continue;
        evidenceSet.push(parseRecoveryEvidence(other.evidenceJson));
    }
    for (const evidence of evidenceSet) {
        for (const loc of [evidence.source, evidence.destination]) {
            if (
                recoveryPath(loc.root, loc.relativePath) === source ||
                (loc.identity.dev === proof.source.identity.dev && loc.identity.ino === proof.source.identity.ino)
            )
                throw new Error('StorageRecoveryReclaimSourceReferenced');
        }
    }
}

/** 明示設定された1件だけ。曖昧な結果はreclaimingのまま停止し、再起動後にも再試行しない。 */
export async function reclaimRecoveryOriginal(
    records: IRecordedDB,
    videos: IVideoFileDB,
    getConfig: () => IConfigFile,
    isIdle: () => Promise<boolean>,
): Promise<boolean> {
    const config = getConfig();
    const selection = reclaimSelection(config);
    if (selection === null || process.platform === 'win32') return false;
    const release = recordingFileReferences.tryExclusive();
    if (release === null) return false;
    try {
        const receipt = await records.findStorageRecoveryReceipt(selection.id);
        if (
            receipt === null ||
            receipt.id !== selection.id ||
            receipt.reclaimState !== 'retained' ||
            receipt.reclaimStartedAt !== null ||
            receipt.reclaimedAt !== null
        )
            return false;
        const e = parseRecoveryEvidence(receipt.evidenceJson);
        if (
            receipt.recordedId !== e.recordedId ||
            receipt.videoFileId !== e.videoFileId ||
            Number(receipt.verifiedAt) !== e.verifiedAt ||
            selection.sha256 !== e.sha256 ||
            Date.now() - e.verifiedAt < MIN_AGE_MS
        )
            return false;
        const src = resolveStorageDirectory(config, 'tmp');
        const dst = resolveStorageDirectory(config, e.destination.name);
        if (
            !src?.mountMarker ||
            !dst?.mountMarker ||
            src.mountMarker !== e.source.marker ||
            dst.mountMarker !== e.destination.marker
        )
            return false;
        const source = recoveryPath(e.source.root, e.source.relativePath);
        const destination = recoveryPath(e.destination.root, e.destination.relativePath);
        const extension = path.extname(source).toLowerCase();
        if (
            !['.ts', '.m2ts', '.mts'].includes(extension) ||
            e.destination.relativePath !== `recovered-${e.recordedId}-${e.videoFileId}${extension}` ||
            [e.source.identity.dev, e.source.identity.ino, e.destination.identity.dev, e.destination.identity.ino].some(
                value => !Number.isSafeInteger(Number(value)),
            )
        )
            throw new Error('StorageRecoveryReclaimUnsafeEvidence');
        if (
            source === path.join(e.source.root, src.mountMarker) ||
            destination === path.join(e.destination.root, dst.mountMarker)
        )
            throw new Error('StorageRecoveryReclaimMarkerPath');
        const timeout = config.recording?.storageProbeTimeoutMs;
        const fingerprint = (c: IConfigFile): string =>
            JSON.stringify([
                reclaimSelection(c),
                c.recordedTmp,
                c.recording?.storageTmpMountMarker,
                c.recorded,
                c.importDirs ?? [],
            ]);
        const initialConfig = fingerprint(config);
        const assertCurrentConfig = (): void => {
            if (fingerprint(getConfig()) !== initialConfig) throw new Error('StorageRecoveryReclaimDeferred');
        };
        const checkConfig = async (): Promise<void> => {
            assertCurrentConfig();
            if (!(await isIdle())) throw new Error('StorageRecoveryReclaimDeferred');
            assertCurrentConfig();
        };
        await checkConfig();
        if (
            (await fs.promises.realpath(src.path)) !== e.source.root ||
            (await fs.promises.realpath(dst.path)) !== e.destination.root
        )
            throw new Error('StorageRecoveryConfigurationChanged');
        await assertStorageMount(src, timeout);
        await assertStorageMount(dst, timeout);
        if (
            (await fs.promises.realpath(source)) !== source ||
            (await fs.promises.realpath(destination)) !== destination
        )
            throw new Error('RecoveryUnsafePath');
        if (
            !matchesRecoveryIdentity(await fs.promises.lstat(source), e.source.identity) ||
            !matchesRecoveryIdentity(await fs.promises.lstat(destination), e.destination.identity)
        )
            throw new Error('StorageRecoveryReclaimFileChanged');
        const flags = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK;
        const input = await fs.promises.open(source, flags);
        try {
            const output = await fs.promises.open(destination, flags);
            try {
                const validate = async (): Promise<void> => {
                    const [a, b, aa, bb] = await Promise.all([
                        input.stat(),
                        output.stat(),
                        fs.promises.lstat(source),
                        fs.promises.lstat(destination),
                    ]);
                    if (
                        !matchesRecoveryIdentity(a, e.source.identity) ||
                        !matchesRecoveryIdentity(aa, e.source.identity) ||
                        !matchesRecoveryIdentity(b, e.destination.identity) ||
                        !matchesRecoveryIdentity(bb, e.destination.identity) ||
                        a.nlink !== 1
                    )
                        throw new Error('StorageRecoveryReclaimFileChanged');
                    await assertStorageMount(src, timeout, input);
                    await assertStorageMount(dst, timeout, output);
                    if (
                        (await fs.promises.realpath(source)) !== source ||
                        (await fs.promises.realpath(destination)) !== destination
                    )
                        throw new Error('RecoveryUnsafePath');
                };
                await validate();
                if (
                    (await recoveryDigest(input, e.size)) !== e.sha256 ||
                    (await recoveryDigest(output, e.size)) !== e.sha256
                )
                    throw new Error('StorageRecoveryReclaimDigestChanged');
                await assertUnreferencedSource(videos, records, config, receipt, e);
                // directory syncが使えないFSではunlink前に中止する。
                const dir = await fs.promises.open(path.dirname(source), 'r');
                try {
                    const initialDir = await dir.stat();
                    if (!initialDir.isDirectory()) throw new Error('StorageRecoveryReclaimUnsafeDirectory');
                    await dir.sync();
                    await checkConfig();
                    await validate();
                    const startedAt = Date.now();
                    await records.beginStorageRecoveryReclaim(receipt, startedAt);
                    // ここから例外時は意図記録を消さない。自動リトライもしない。
                    await checkConfig();
                    await assertUnreferencedSource(videos, records, getConfig(), receipt, e);
                    const currentRecorded = await records.findId(e.recordedId);
                    if (
                        currentRecorded === null ||
                        currentRecorded.isRecording !== false ||
                        currentRecorded.isProtected !== false ||
                        currentRecorded.endReason !== 'storage-publish-recovered'
                    )
                        throw new Error('StorageRecoveryReclaimDestinationChanged');
                    await checkConfig();
                    await validate();
                    const currentDir = await fs.promises.stat(path.dirname(source));
                    if (initialDir.dev !== currentDir.dev || initialDir.ino !== currentDir.ino)
                        throw new Error('StorageRecoveryReclaimUnsafeDirectory');
                    const [lastSource, lastDestination, sourceMarker, destinationMarker] = await Promise.all([
                        fs.promises.lstat(source),
                        fs.promises.lstat(destination),
                        fs.promises.lstat(path.join(e.source.root, src.mountMarker!)),
                        fs.promises.lstat(path.join(e.destination.root, dst.mountMarker!)),
                    ]);
                    const markerMatches = (stat: fs.Stats, marker: fs.Stats): boolean =>
                        stat.dev === marker.dev && stat.ino === marker.ino;
                    if (
                        !matchesRecoveryIdentity(lastSource, e.source.identity) ||
                        lastSource.nlink !== 1 ||
                        !matchesRecoveryIdentity(lastDestination, e.destination.identity) ||
                        !sourceMarker.isFile() ||
                        !destinationMarker.isFile() ||
                        sourceMarker.dev !== lastSource.dev ||
                        destinationMarker.dev !== lastDestination.dev ||
                        markerMatches(lastSource, sourceMarker) ||
                        markerMatches(lastSource, destinationMarker) ||
                        markerMatches(lastDestination, sourceMarker) ||
                        markerMatches(lastDestination, destinationMarker)
                    )
                        throw new Error('StorageRecoveryReclaimFileChanged');
                    assertCurrentConfig();
                    await fs.promises.unlink(source);
                    await dir.sync();
                    await records.finishStorageRecoveryReclaim(receipt, startedAt, Date.now());
                    return true;
                } finally {
                    await dir.close();
                }
            } finally {
                await output.close();
            }
        } finally {
            await input.close();
        }
    } finally {
        release();
    }
}
