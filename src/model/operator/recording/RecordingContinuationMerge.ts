import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import IConfigFile, { RecordedDirInfo } from '../../IConfigFile';
import { assertStorageMount } from '../storage/StorageMountGuard';
import { acquireRecordingCapacity, assertCapacityLeaseFile, capacityFloorBytes } from './RecordingCapacityLease';
import { resolveStorageFallbackConfig } from './RecordedDirCapacity';

interface SourceIdentity {
    device: number;
    inode: number;
    size: number;
    mtimeMs: number;
    ctimeMs: number;
}
export interface MergeSource {
    filePath: string;
    dir: RecordedDirInfo;
    identity: SourceIdentity;
}
interface MediaProbe {
    duration: number;
    layout: string[];
    format: string;
}
export interface MergeResult {
    filePath: string;
    relativePath: string;
    size: number;
    duration: number;
    identity: SourceIdentity;
}
function boundedInt(value: unknown, fallback: number, min: number, max: number): number {
    return typeof value === 'number' && Number.isFinite(value)
        ? Math.max(min, Math.min(max, Math.round(value)))
        : fallback;
}
export function mergeSourceIdentity(s: fs.Stats): SourceIdentity {
    if (
        !s.isFile() ||
        ![s.dev, s.ino, s.size].every(n => Number.isSafeInteger(n) && n > 0) ||
        ![s.mtimeMs, s.ctimeMs].every(Number.isFinite)
    )
        throw new Error('InvalidMergeSource');
    return { device: s.dev, inode: s.ino, size: s.size, mtimeMs: s.mtimeMs, ctimeMs: s.ctimeMs };
}
async function syncDir(dir: string): Promise<void> {
    const h = await fs.promises.open(dir, 'r');
    try {
        await h.sync();
    } finally {
        await h.close();
    }
}
async function writeExclusive(file: string, data: string): Promise<void> {
    const h = await fs.promises.open(file, 'wx', 0o600);
    try {
        await h.writeFile(data);
        await h.sync();
    } finally {
        await h.close();
    }
}

/** 期限・出力サイズの上限。kill要求ではなく実closeまで待つ。 */
async function runMediaTool(bin: string, args: string[], deadline: number, capture: boolean): Promise<string> {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error('ContinuationMergeTimeout');
    return new Promise((resolve, reject) => {
        const child = spawn(bin, args, { stdio: ['ignore', capture ? 'pipe' : 'ignore', 'pipe'], windowsHide: true });
        let failure: Error | null = null;
        let total = 0;
        const chunks: Buffer[] = [];
        const fail = (err: Error): void => {
            if (failure !== null) return;
            failure = err;
            try {
                child.kill('SIGKILL');
            } catch {
                /* wait for close */
            }
        };
        child.stdout?.on('data', (chunk: Buffer) => {
            total += chunk.length;
            if (total > 1024 * 1024) fail(new Error('ContinuationMergeProbeTooLarge'));
            else chunks.push(chunk);
        });
        // stderr is drained but never copied into untrusted UI output.
        child.stderr?.on('data', () => {});
        child.on('error', err => {
            failure ??= err;
        });
        const timer = setTimeout(() => fail(new Error('ContinuationMergeTimeout')), remaining);
        child.once('close', code => {
            clearTimeout(timer);
            if (failure !== null) reject(failure);
            else if (code !== 0) reject(new Error('ContinuationMergeMediaToolFailed'));
            else resolve(Buffer.concat(chunks).toString('utf8'));
        });
    });
}
async function probe(bin: string, file: string, deadline: number): Promise<MediaProbe> {
    const stdout = await runMediaTool(
        bin,
        [
            '-v',
            'error',
            '-protocol_whitelist',
            'file,pipe',
            '-show_entries',
            'format=duration,format_name:stream=codec_type,codec_name,width,height,channels,sample_rate',
            '-of',
            'json',
            '-i',
            file,
        ],
        deadline,
        true,
    );
    const result = JSON.parse(stdout);
    const duration = Number(result.format?.duration);
    if (!Number.isFinite(duration) || duration <= 0 || !Array.isArray(result.streams))
        throw new Error('ContinuationMergeInvalidDuration');
    const video = result.streams.filter((s: any) => s.codec_type === 'video');
    const audio = result.streams.filter((s: any) => s.codec_type === 'audio');
    if (video.length !== 1 || audio.length > 8) throw new Error('ContinuationMergeUnsupportedLayout');
    const layout = [...video, ...audio].map(s =>
        JSON.stringify([
            s.codec_type,
            s.codec_name,
            Number(s.width ?? 0),
            Number(s.height ?? 0),
            Number(s.channels ?? 0),
            Number(s.sample_rate ?? 0),
        ]),
    );
    return { duration, layout, format: String(result.format?.format_name ?? '') };
}
export function concatFileLine(filePath: string): string {
    if (!path.isAbsolute(filePath) || Array.from(filePath).some(c => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127))
        throw new Error('ContinuationMergeUnsafePath');
    // ffconcat quoting, not shell quoting. Backslashes are literal within single quotes.
    return "file '" + filePath.replace(/'/g, "'\\''") + "'";
}
async function validateSource(source: MergeSource, timeoutMs: number): Promise<void> {
    if (!source.dir.mountMarker) throw new Error('ContinuationMergeMarkerRequired');
    await assertStorageMount(source.dir, timeoutMs);
    const root = await fs.promises.realpath(source.dir.path);
    const file = await fs.promises.realpath(source.filePath);
    const relative = path.relative(root, file);
    if (
        !relative ||
        relative === '..' ||
        relative.startsWith('..' + path.sep) ||
        path.isAbsolute(relative) ||
        file !== source.filePath ||
        JSON.stringify(mergeSourceIdentity(await fs.promises.lstat(file))) !== JSON.stringify(source.identity)
    )
        throw new Error('ContinuationMergeSourceChanged');
    if (source.identity.size % 188 !== 0) throw new Error('ContinuationMergeUnalignedSource');
}
export async function mergeRecordingContinuations(
    config: IConfigFile,
    recordedId: number,
    sources: readonly MergeSource[],
    destination: RecordedDirInfo,
): Promise<MergeResult> {
    if (
        process.platform === 'win32' ||
        !Number.isSafeInteger(recordedId) ||
        recordedId <= 0 ||
        sources.length < 2 ||
        sources.length > 8 ||
        !destination.mountMarker
    )
        throw new Error('ContinuationMergeUnavailable');
    const storage = resolveStorageFallbackConfig(config.recording);
    const timeoutMs = storage.probeTimeoutMs ?? 3000;
    const deadline =
        Date.now() + boundedInt(config.recording?.storageContinuationMergeTimeoutSec, 3600, 60, 21600) * 1000;
    const seen = new Set<string>();
    let totalBytes = 0;
    const probes: MediaProbe[] = [];
    for (const source of sources) {
        await validateSource(source, timeoutMs);
        const key = `${source.identity.device}:${source.identity.inode}`;
        if (seen.has(key)) throw new Error('ContinuationMergeDuplicateSource');
        seen.add(key);
        totalBytes += source.identity.size;
        concatFileLine(source.filePath);
        const media = await probe(config.ffprobe, source.filePath, deadline);
        if (!media.format.split(',').includes('mpegts')) throw new Error('ContinuationMergeNotTS');
        if (probes.length && JSON.stringify(probes[0].layout) !== JSON.stringify(media.layout))
            throw new Error('ContinuationMergeLayoutChanged');
        probes.push(media);
    }
    if (!Number.isSafeInteger(totalBytes) || totalBytes <= 0) throw new Error('ContinuationMergeInvalidSize');
    await assertStorageMount(destination, timeoutMs);
    const root = await fs.promises.realpath(destination.path);
    const rootBefore = await fs.promises.stat(root);
    const lease = await acquireRecordingCapacity(
        root,
        Math.ceil(totalBytes * 1.1),
        capacityFloorBytes(storage.marginBytes, destination.limitThreshold),
        timeoutMs,
    );
    try {
        await assertStorageMount(destination, timeoutMs);
        const currentRoot = await fs.promises.stat(root);
        if (
            (await fs.promises.realpath(destination.path)) !== root ||
            currentRoot.dev !== rootBefore.dev ||
            currentRoot.ino !== rootBefore.ino
        )
            throw new Error('ContinuationMergeDestinationChanged');
        const folder = path.join(root, `.epgstation-merge-${recordedId}-${randomUUID()}`);
        await fs.promises.mkdir(folder, { mode: 0o700 });
        await syncDir(root);
        await writeExclusive(
            path.join(folder, 'manifest.json'),
            JSON.stringify(
                {
                    version: 1,
                    recordedId,
                    sources,
                    createdAt: Date.now(),
                    coverage: 'partial',
                    output: 'merged.mkv',
                    note: 'AV-only remux, missing intervals are not restored. Source files retained.',
                },
                null,
                2,
            ),
        );
        const list = path.join(folder, 'inputs.ffconcat');
        await writeExclusive(
            list,
            'ffconcat version 1.0\n' + sources.map(s => concatFileLine(s.filePath)).join('\n') + '\n',
        );
        await syncDir(folder);
        const output = path.join(folder, 'merged.mkv');
        for (const source of sources) await validateSource(source, timeoutMs);
        await runMediaTool(
            config.ffmpeg,
            [
                '-nostdin',
                '-hide_banner',
                '-v',
                'error',
                '-xerror',
                '-f',
                'concat',
                '-safe',
                '0',
                '-protocol_whitelist',
                'file,pipe',
                '-i',
                list,
                '-map',
                '0:v:0',
                '-map',
                '0:a?',
                '-c',
                'copy',
                '-fs',
                String(Math.ceil(totalBytes * 1.1)),
                '-avoid_negative_ts',
                'make_zero',
                '-f',
                'matroska',
                '-n',
                output,
            ],
            deadline,
            false,
        );
        const created = mergeSourceIdentity(await fs.promises.lstat(output));
        const merged = await probe(config.ffprobe, output, deadline);
        const expectedDuration = probes.reduce((sum, p) => sum + p.duration, 0);
        if (
            !merged.format.split(',').includes('matroska') ||
            JSON.stringify(merged.layout) !== JSON.stringify(probes[0].layout) ||
            Math.abs(merged.duration - expectedDuration) > Math.max(1, sources.length * 0.5 + expectedDuration * 0.001)
        )
            throw new Error('ContinuationMergeOutputMismatch');
        // Full decode, not just ffprobe. Decode failure leaves output unpublished.
        await runMediaTool(
            config.ffmpeg,
            [
                '-nostdin',
                '-hide_banner',
                '-v',
                'error',
                '-xerror',
                '-threads',
                '2',
                '-protocol_whitelist',
                'file,pipe',
                '-i',
                output,
                '-map',
                '0:v:0',
                '-map',
                '0:a?',
                '-f',
                'null',
                '-',
            ],
            deadline,
            false,
        );
        for (const source of sources) await validateSource(source, timeoutMs);
        const stat = await fs.promises.lstat(output);
        const identity = mergeSourceIdentity(stat);
        if (
            JSON.stringify(identity) !== JSON.stringify(created) ||
            identity.device !== rootBefore.dev ||
            identity.size > Math.ceil(totalBytes * 1.1) ||
            (await fs.promises.realpath(output)) !== output
        )
            throw new Error('ContinuationMergeDestinationChanged');
        const handle = await fs.promises.open(
            output,
            fs.constants.O_RDWR | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK,
        );
        try {
            if (JSON.stringify(mergeSourceIdentity(await handle.stat())) !== JSON.stringify(identity))
                throw new Error('ContinuationMergeDestinationChanged');
            await assertCapacityLeaseFile(lease, handle);
            await assertStorageMount(destination, timeoutMs, handle);
            await handle.sync();
        } finally {
            await handle.close();
        }
        if (JSON.stringify(mergeSourceIdentity(await fs.promises.lstat(output))) !== JSON.stringify(identity))
            throw new Error('ContinuationMergeDestinationChanged');
        await writeExclusive(
            path.join(folder, 'finished.json'),
            JSON.stringify(
                {
                    version: 1,
                    endedAt: Date.now(),
                    outputIdentity: identity,
                    duration: merged.duration,
                    coverage: 'partial',
                    avDecoded: true,
                    note: 'No assertion of full broadcast coverage.',
                },
                null,
                2,
            ),
        );
        await syncDir(folder);
        return {
            filePath: output,
            relativePath: path.relative(root, output),
            size: identity.size,
            duration: merged.duration,
            identity,
        };
    } finally {
        lease.release();
    }
}
