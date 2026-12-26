import * as fs from 'node:fs';
import * as path from 'node:path';
import IConfigFile from '../../IConfigFile';
import RecordingContinuationIndex from '../../../db/entities/RecordingContinuationIndex';
import { resolveStorageDirectory } from '../storage/StorageMountGuard';
import {
    parseContinuationPlan,
    parseContinuationIdentity,
    continuationOrdinal,
    continuationFileName,
} from './RecordingContinuationPlan';

export type ContinuationInspection = 'present' | 'missing' | 'changed' | 'unconfirmed' | 'unavailable';
const MAX_MANIFEST = 32768;
const pending = new Map<string, Promise<ContinuationInspection>>();
const MAX_PENDING_INSPECTIONS = 4;

async function readManifest(file: string, device: number): Promise<Record<string, unknown>> {
    const before = await fs.promises.lstat(file);
    if (!before.isFile() || before.dev !== device || before.size > MAX_MANIFEST)
        throw new Error('InvalidContinuationManifest');
    const handle = await fs.promises.open(
        file,
        fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK,
    );
    try {
        const stat = await handle.stat();
        if (!stat.isFile() || stat.dev !== before.dev || stat.ino !== before.ino || stat.size !== before.size)
            throw new Error('InvalidContinuationManifest');
        const buffer = Buffer.alloc(MAX_MANIFEST + 1);
        let offset = 0;
        while (offset < buffer.length) {
            const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
            if (bytesRead === 0) break;
            offset += bytesRead;
        }
        const after = await handle.stat();
        if (offset !== stat.size || after.size !== stat.size || after.mtimeMs !== stat.mtimeMs || offset > MAX_MANIFEST)
            throw new Error('InvalidContinuationManifest');
        const data = JSON.parse(buffer.subarray(0, offset).toString('utf8'));
        if (data === null || typeof data !== 'object' || Array.isArray(data))
            throw new Error('InvalidContinuationManifest');
        return data;
    } finally {
        await handle.close();
    }
}

async function inspect(row: RecordingContinuationIndex, config: IConfigFile): Promise<ContinuationInspection> {
    const plan = parseContinuationPlan(row.planJson);
    if (
        row.recordedId !== plan.recordedId ||
        row.sessionId !== plan.sessionId ||
        row.segmentNo !== continuationOrdinal(plan) ||
        !['planned', 'opened', 'closed'].includes(row.state)
    )
        return 'changed';
    const dir = resolveStorageDirectory(config, plan.destinationName);
    if (!dir || dir.mountMarker !== plan.marker || process.platform === 'win32') return 'unavailable';
    const root = await fs.promises.realpath(dir.path);
    if (root !== plan.root) return 'changed';
    // 内部で別のPromise.raceを使わず、OS I/O終了まで外側のpendingを維持する。
    const mount = async (): Promise<fs.Stats> => {
        const stat = await fs.promises.stat(root);
        const marker = await fs.promises.lstat(path.join(root, plan.marker));
        if (
            !stat.isDirectory() ||
            stat.dev !== plan.rootDevice ||
            stat.ino !== plan.rootInode ||
            !marker.isFile() ||
            marker.dev !== stat.dev ||
            (await fs.promises.realpath(dir.path)) !== root
        )
            throw new Error('ContinuationMountUnavailable');
        return stat;
    };
    const rootStat = await mount();
    const folder = path.join(root, plan.folder);
    const segment = path.join(folder, continuationFileName(plan));
    let stat: fs.Stats;
    try {
        const parent = await fs.promises.lstat(folder);
        if (!parent.isDirectory() || parent.dev !== rootStat.dev || (await fs.promises.realpath(folder)) !== folder)
            return 'changed';
        stat = await fs.promises.lstat(segment);
    } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
        const latest = await mount();
        return latest.dev === rootStat.dev &&
            latest.ino === rootStat.ino &&
            (await fs.promises.realpath(dir.path)) === root
            ? 'missing'
            : 'unavailable';
    }
    if (!stat.isFile() || stat.dev !== rootStat.dev || (await fs.promises.realpath(segment)) !== segment)
        return 'changed';
    if (row.state === 'planned') return 'unconfirmed';
    const identity = parseContinuationIdentity(row.identityJson ?? '');
    if (identity.device !== stat.dev || identity.inode !== stat.ino) return 'changed';
    if (row.state !== 'closed') return 'unconfirmed';
    const size = Number(row.observedSize);
    if (!Number.isSafeInteger(size) || size <= 0 || size % 188 !== 0 || stat.size !== size) return 'changed';
    try {
        const manifest = await readManifest(path.join(folder, 'manifest.json'), stat.dev);
        const finished = await readManifest(path.join(folder, 'finished.json'), stat.dev);
        if (
            manifest.version !== 1 ||
            manifest.recordedId !== plan.recordedId ||
            manifest.sessionId !== plan.sessionId ||
            manifest.videoFileId !== plan.videoFileId ||
            manifest.reserveId !== plan.reserveId ||
            manifest.destinationName !== plan.destinationName ||
            manifest.destinationDevice !== String(stat.dev) ||
            manifest.segment !== continuationFileName(plan) ||
            finished.version !== 1 ||
            finished.observedFileSize !== size ||
            finished.bytesAccepted !== size
        )
            return 'changed';
    } catch (err) {
        if ((err as NodeJS.ErrnoException).code && (err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
        return 'changed';
    }
    await mount();
    const latest = await fs.promises.lstat(segment);
    if (
        !latest.isFile() ||
        latest.dev !== stat.dev ||
        latest.ino !== stat.ino ||
        latest.size !== size ||
        latest.mtimeMs !== stat.mtimeMs ||
        latest.ctimeMs !== stat.ctimeMs ||
        (await fs.promises.realpath(dir.path)) !== root
    )
        return 'changed';
    return 'present'; // identity and size only, NOT a hash/decoding test.
}

/** 読み取り専用。同じ索引・設定の照合を共有し、OS I/O未終了時の増殖を4件に制限する。 */
export async function inspectRecordingContinuation(
    row: RecordingContinuationIndex,
    config: IConfigFile,
    timeoutMs = 3000,
): Promise<ContinuationInspection> {
    const ms = Number.isFinite(timeoutMs) ? Math.max(100, Math.min(30000, timeoutMs)) : 3000;
    let key: string;
    let snapshot: IConfigFile;
    try {
        const plan = parseContinuationPlan(row.planJson);
        const dir = resolveStorageDirectory(config, plan.destinationName);
        if (!dir) return 'unavailable';
        key = JSON.stringify([
            row.recordedId,
            row.sessionId,
            row.segmentNo,
            row.state,
            row.planJson,
            row.identityJson,
            row.observedSize,
            dir.path,
            dir.mountMarker,
        ]);
        snapshot = { ...config, recorded: [{ ...dir }] };
    } catch {
        return 'unavailable';
    }
    let task = pending.get(key);
    if (task === undefined) {
        if (pending.size >= MAX_PENDING_INSPECTIONS) return 'unavailable';
        const start = inspect({ ...row }, snapshot)
            .catch((): ContinuationInspection => 'unavailable')
            .finally(() => {
                if (pending.get(key) === start) pending.delete(key);
            });
        pending.set(key, start);
        task = start;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        return await Promise.race([
            task,
            new Promise<ContinuationInspection>(resolve => {
                timer = setTimeout(() => resolve('unavailable'), ms);
            }),
        ]);
    } finally {
        if (timer !== undefined) clearTimeout(timer);
    }
}
