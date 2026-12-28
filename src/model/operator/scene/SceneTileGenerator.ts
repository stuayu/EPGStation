import { spawn, type ChildProcess, type SpawnOptions } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

export interface SceneTileManifest {
    version: 1;
    intervalSeconds: 10;
    frameWidth: 320;
    frameHeight: 180;
    columns: number;
    rows: number;
    frameCount: number;
    timestamps: number[];
}

export interface SceneTileGenerateOptions {
    ffmpeg: string;
    inputPath: string;
    outputPath: string;
    durationSeconds: number;
    /** `RecordedServiceUtil.getRecordedVideoMapArgs()` for all-service recordings. */
    videoMapArgs?: string[];
    timeoutMs?: number;
}

const INTERVAL_SECONDS = 10;
const FRAME_WIDTH = 320;
const FRAME_HEIGHT = 180;
const MIN_TILE_COLUMNS = 10;
const MAX_TILE_COLUMNS = 50;
const DEFAULT_TIMEOUT_MS = 60 * 60 * 1000;
const STDERR_LIMIT = 8 * 1024;

type SpawnProcess = typeof spawn;
type SetPriority = (pid: number, priority: number) => void;

const setProcessPriority: SetPriority = (pid, priority) => {
    const processWithPriority = process as typeof process & { setPriority?: SetPriority };
    if (typeof processWithPriority.setPriority !== 'function') throw new Error('ProcessPriorityUnavailable');
    processWithPriority.setPriority.call(process, pid, priority);
};

export function createSceneTileManifest(durationSeconds: number): SceneTileManifest {
    if (Number.isFinite(durationSeconds) === false || durationSeconds <= 0) {
        throw new Error('SceneTileInvalidDuration');
    }

    // fps=1/10 emits at t=0, 10, 20... while the timestamp is before EOF.
    const frameCount = Math.ceil(durationSeconds / INTERVAL_SECONDS);
    // Keep the sprite near 16:9 while limiting each dimension for browser texture limits.
    const columns = Math.min(MAX_TILE_COLUMNS, Math.max(MIN_TILE_COLUMNS, Math.ceil(Math.sqrt((frameCount * 16) / 9))));
    const rows = Math.ceil(frameCount / columns);
    return {
        version: 1,
        intervalSeconds: INTERVAL_SECONDS,
        frameWidth: FRAME_WIDTH,
        frameHeight: FRAME_HEIGHT,
        columns,
        rows,
        frameCount,
        timestamps: Array.from({ length: frameCount }, (_value, index) => index * INTERVAL_SECONDS),
    };
}

export function createSceneTileFfmpegArgs(
    inputPath: string,
    outputPath: string,
    manifest: SceneTileManifest,
    videoMapArgs: string[] = [],
): string[] {
    const filter = [
        'fps=1/10:round=down',
        `scale=${FRAME_WIDTH}:${FRAME_HEIGHT}:flags=fast_bilinear`,
        `tile=layout=${manifest.columns}x${manifest.rows}:nb_frames=${manifest.frameCount}`,
    ].join(',');
    return [
        '-hide_banner',
        '-nostdin',
        '-loglevel',
        'error',
        '-i',
        inputPath,
        ...videoMapArgs,
        '-an',
        '-vf',
        filter,
        '-frames:v',
        '1',
        '-c:v',
        'libwebp',
        '-quality',
        '70',
        '-y',
        outputPath,
    ];
}

/** Extracts one WebP contact sheet and its timestamp manifest with one ffmpeg decode. */
export default class SceneTileGenerator {
    constructor(
        private readonly spawnProcess: SpawnProcess = spawn,
        private readonly setPriority: SetPriority = setProcessPriority,
        private readonly platform: NodeJS.Platform = process.platform,
    ) {}

    public async generate(options: SceneTileGenerateOptions): Promise<SceneTileManifest> {
        const manifest = createSceneTileManifest(options.durationSeconds);
        const args = createSceneTileFfmpegArgs(options.inputPath, options.outputPath, manifest, options.videoMapArgs);
        const manifestPath = getSceneTileManifestPath(options.outputPath);
        const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
        if (Number.isFinite(timeoutMs) === false || timeoutMs <= 0) throw new Error('SceneTileInvalidTimeout');

        try {
            await this.run(options.ffmpeg, args, timeoutMs);
            await fs.promises.writeFile(manifestPath, `${JSON.stringify(manifest)}\n`, 'utf8');
            return manifest;
        } catch (err) {
            await Promise.all([
                fs.promises.rm(options.outputPath, { force: true }),
                fs.promises.rm(manifestPath, { force: true }),
            ]);
            throw err;
        }
    }

    private run(ffmpeg: string, args: string[], timeoutMs: number): Promise<void> {
        return new Promise((resolve, reject) => {
            let child: ChildProcess;
            try {
                const spawnOptions: SpawnOptions = {
                    shell: false,
                    windowsHide: true,
                    stdio: ['ignore', 'ignore', 'pipe'],
                };
                child = this.spawnProcess(ffmpeg, args, spawnOptions);
            } catch (err) {
                reject(err);
                return;
            }

            let settled = false;
            let stderr = '';
            let timedOut = false;
            let killGraceTimer: ReturnType<typeof setTimeout> | undefined;
            const finish = (error?: Error): void => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                if (killGraceTimer !== undefined) clearTimeout(killGraceTimer);
                if (error !== undefined) reject(error);
                else resolve();
            };
            const timer = setTimeout(() => {
                timedOut = true;
                try {
                    child.kill('SIGKILL');
                } catch (_err) {
                    finish(new Error('SceneTileFfmpegTimeout'));
                    return;
                }
                // Keep the shared queue occupied until FFmpeg closes after SIGKILL.
                killGraceTimer = setTimeout(() => finish(new Error('SceneTileFfmpegTimeout')), 5000);
            }, timeoutMs);

            if (child.pid !== undefined) {
                // Windows 19 is idle priority; Unix 10 is a best-effort nice value.
                // Lack of permission to lower priority must not change recording state.
                try {
                    this.setPriority(child.pid, this.platform === 'win32' ? 19 : 10);
                } catch (_err) {
                    // Best effort: ffmpeg still runs with a bounded lifetime and one worker.
                }
            }

            child.stderr?.on('data', chunk => {
                stderr = `${stderr}${String(chunk)}`.slice(-STDERR_LIMIT);
            });
            child.once('error', err => finish(timedOut ? new Error('SceneTileFfmpegTimeout') : err));
            child.once('close', (code, signal) => {
                if (timedOut) {
                    finish(new Error('SceneTileFfmpegTimeout'));
                    return;
                }
                if (code === 0) {
                    finish();
                    return;
                }
                finish(new Error(`SceneTileFfmpegExit:${String(code)}:${String(signal)}:${stderr}`));
            });
        });
    }
}

export function getSceneTileManifestPath(tilePath: string): string {
    return path.extname(tilePath).toLowerCase() === '.webp'
        ? `${tilePath.slice(0, -path.extname(tilePath).length)}.json`
        : `${tilePath}.json`;
}
