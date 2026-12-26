import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import StorageRecoveryReceipt from '../../../db/entities/StorageRecoveryReceipt';
import StorageRecoveryRepublishReceipt from '../../../db/entities/StorageRecoveryRepublishReceipt';
import { RecordedDirInfo } from '../../IConfigFile';
import { assertStorageMount, validStorageMarker } from './StorageMountGuard';

interface Identity {
    dev: string;
    ino: string;
    size: number;
    mtimeMs: number;
    ctimeMs: number;
}
interface Location {
    name: string;
    root: string;
    relativePath: string;
    marker: string | null;
    identity: Identity;
}
export interface RecoveryEvidence {
    version: 1;
    recordedId: number;
    videoFileId: number;
    verifiedAt: number;
    sha256: string;
    size: number;
    source: Location;
    destination: Location;
}

export function sameRecoveryLocation(a: Location, b: Location): boolean {
    return (
        a.name === b.name &&
        a.root === b.root &&
        a.relativePath === b.relativePath &&
        a.marker === b.marker &&
        a.identity.dev === b.identity.dev &&
        a.identity.ino === b.identity.ino &&
        a.identity.size === b.identity.size &&
        a.identity.mtimeMs === b.identity.mtimeMs &&
        a.identity.ctimeMs === b.identity.ctimeMs
    );
}

/** TypeORM bigint values may be numbers or decimal strings. Reject coercions and unsafe values. */
export function recoveryTimeMatches(value: unknown, expected: number): boolean {
    return (
        Number.isSafeInteger(expected) &&
        expected > 0 &&
        (typeof value === 'number' || (typeof value === 'string' && /^[1-9]\d*$/.test(value))) &&
        Number(value) === expected
    );
}

export function identityOf(stat: fs.Stats): Identity {
    return {
        dev: String(stat.dev),
        ino: String(stat.ino),
        size: stat.size,
        mtimeMs: stat.mtimeMs,
        ctimeMs: stat.ctimeMs,
    };
}
export function matchesRecoveryIdentity(stat: fs.Stats, identity: Identity): boolean {
    const current = identityOf(stat);
    return (
        stat.isFile() &&
        current.dev === identity.dev &&
        current.ino === identity.ino &&
        current.size === identity.size &&
        current.mtimeMs === identity.mtimeMs &&
        current.ctimeMs === identity.ctimeMs
    );
}
/** Read exactly the verified size, including a one-byte EOF check. */
export async function recoveryDigest(
    handle: fs.promises.FileHandle,
    size: number,
    assertActive?: () => Promise<void>,
): Promise<string> {
    if (!Number.isSafeInteger(size) || size <= 0) throw new Error('RecoveryInvalidSize');
    const hash = createHash('sha256');
    const buffer = Buffer.allocUnsafe(Math.min(size, 1024 * 1024));
    let offset = 0,
        checkedAt = -Infinity;
    while (offset < size) {
        if (assertActive && performance.now() - checkedAt >= 1000) {
            await assertActive();
            checkedAt = performance.now();
        }
        const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, size - offset), offset);
        if (bytesRead === 0) throw new Error('RecoveryDigestSizeChanged');
        hash.update(buffer.subarray(0, bytesRead));
        offset += bytesRead;
    }
    if ((await handle.read(buffer, 0, 1, offset)).bytesRead !== 0) throw new Error('RecoveryDigestSizeChanged');
    return hash.digest('hex');
}
const positiveInt = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;

export function recoveryPath(root: string, relative: string): string {
    if (!path.isAbsolute(root) || path.isAbsolute(relative)) throw new Error('InvalidRecoveryEvidencePath');
    const absolute = path.resolve(root, relative);
    const rel = path.relative(root, absolute);
    if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel))
        throw new Error('InvalidRecoveryEvidencePath');
    return absolute;
}

export function parseRecoveryEvidence(value: string): RecoveryEvidence {
    if (typeof value !== 'string' || value.length > 32768) throw new Error('InvalidRecoveryEvidence');
    const e = JSON.parse(value) as RecoveryEvidence;
    if (
        !e ||
        e.version !== 1 ||
        !positiveInt(e.recordedId) ||
        !positiveInt(e.videoFileId) ||
        !positiveInt(e.verifiedAt) ||
        !positiveInt(e.size) ||
        typeof e.sha256 !== 'string' ||
        !/^[0-9a-f]{64}$/.test(e.sha256)
    )
        throw new Error('InvalidRecoveryEvidence');
    for (const loc of [e.source, e.destination]) {
        if (
            !loc ||
            typeof loc.name !== 'string' ||
            !loc.name ||
            typeof loc.root !== 'string' ||
            typeof loc.relativePath !== 'string' ||
            (loc.marker !== null && !validStorageMarker(loc.marker)) ||
            !loc.identity ||
            typeof loc.identity.dev !== 'string' ||
            !/^\d+$/.test(loc.identity.dev) ||
            typeof loc.identity.ino !== 'string' ||
            !/^\d+$/.test(loc.identity.ino) ||
            loc.identity.size !== e.size ||
            !Number.isFinite(loc.identity.mtimeMs) ||
            !Number.isFinite(loc.identity.ctimeMs)
        )
            throw new Error('InvalidRecoveryEvidence');
        recoveryPath(loc.root, loc.relativePath);
    }
    if (
        e.source.name !== 'tmp' ||
        e.destination.name === 'tmp' ||
        e.destination.marker === null ||
        (e.source.identity.dev === e.destination.identity.dev &&
            e.source.identity.ino === e.destination.identity.ino) ||
        recoveryPath(e.source.root, e.source.relativePath) ===
            recoveryPath(e.destination.root, e.destination.relativePath)
    )
        throw new Error('InvalidRecoveryEvidence');
    return e;
}

/** History integrity check for read-only diagnostics and cleanup protection. */
export function parseRepublishHistory(
    receipt: StorageRecoveryReceipt,
    history: StorageRecoveryRepublishReceipt,
): RecoveryEvidence {
    const old = parseRecoveryEvidence(receipt.evidenceJson);
    const current = parseRecoveryEvidence(history.evidenceJson);
    if (
        receipt.reclaimState !== 'republished' ||
        receipt.reclaimStartedAt !== null ||
        receipt.reclaimedAt !== null ||
        receipt.reviewedAt !== null ||
        receipt.recordedId !== old.recordedId ||
        receipt.videoFileId !== old.videoFileId ||
        !recoveryTimeMatches(receipt.verifiedAt, old.verifiedAt) ||
        !Number.isSafeInteger(history.id) ||
        history.id <= 0 ||
        history.receiptId !== receipt.id ||
        history.recordedId !== receipt.recordedId ||
        history.videoFileId !== receipt.videoFileId ||
        history.originalEvidenceJson !== receipt.evidenceJson ||
        !recoveryTimeMatches(history.verifiedAt, current.verifiedAt) ||
        current.recordedId !== old.recordedId ||
        current.videoFileId !== old.videoFileId ||
        current.verifiedAt < old.verifiedAt ||
        current.sha256 !== old.sha256 ||
        current.size !== old.size ||
        !sameRecoveryLocation(current.source, old.source) ||
        current.destination.name === old.destination.name ||
        current.destination.root === old.destination.root ||
        (current.destination.identity.dev === old.destination.identity.dev &&
            current.destination.identity.ino === old.destination.identity.ino)
    )
        throw new Error('InvalidStorageRepublishReceipt');
    return current;
}

/** Every republished receipt has exactly one history; missing or orphan proof blocks cleanup. */
export function parseRepublishHistories(
    receipts: StorageRecoveryReceipt[],
    histories: StorageRecoveryRepublishReceipt[],
): RecoveryEvidence[] {
    const byId = new Map(receipts.map(receipt => [receipt.id, receipt]));
    const seen = new Set<number>();
    const result = histories.map(history => {
        const receipt = byId.get(history.receiptId);
        if (!receipt || seen.has(history.receiptId)) throw new Error('InvalidStorageRepublishHistorySet');
        seen.add(history.receiptId);
        return parseRepublishHistory(receipt, history);
    });
    if (receipts.some(receipt => receipt.reclaimState === 'republished' && !seen.has(receipt.id)))
        throw new Error('InvalidStorageRepublishHistorySet');
    return result;
}

/** 再検証のみ。証跡の内容を根拠にunlinkする処理ではない。 */
export async function verifyRecoveryEvidence(
    evidence: RecoveryEvidence,
    sourceDir: RecordedDirInfo,
    destinationDir: RecordedDirInfo,
    timeoutMs: number,
): Promise<void> {
    const e = parseRecoveryEvidence(JSON.stringify(evidence));
    const verify = async (loc: Location, dir: RecordedDirInfo): Promise<void> => {
        if (
            dir.name !== loc.name ||
            (dir.mountMarker || null) !== loc.marker ||
            (await fs.promises.realpath(dir.path)) !== loc.root
        )
            throw new Error('RecoveryConfigurationChanged');
        await assertStorageMount(dir, timeoutMs);
        const file = recoveryPath(loc.root, loc.relativePath);
        if ((await fs.promises.realpath(file)) !== file) throw new Error('RecoveryUnsafePath');
        if (!matchesRecoveryIdentity(await fs.promises.lstat(file), loc.identity))
            throw new Error('RecoveryFileChanged');
        const handle = await fs.promises.open(
            file,
            fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK,
        );
        try {
            if (!matchesRecoveryIdentity(await handle.stat(), loc.identity)) throw new Error('RecoveryFileChanged');
            await assertStorageMount(dir, timeoutMs, handle);
            if ((await recoveryDigest(handle, e.size)) !== e.sha256) throw new Error('RecoveryDigestChanged');
            if (
                !matchesRecoveryIdentity(await handle.stat(), loc.identity) ||
                !matchesRecoveryIdentity(await fs.promises.lstat(file), loc.identity)
            )
                throw new Error('RecoveryFileChanged');
            await assertStorageMount(dir, timeoutMs, handle);
        } finally {
            await handle.close();
        }
    };
    await verify(e.source, sourceDir);
    await verify(e.destination, destinationDir);
}
