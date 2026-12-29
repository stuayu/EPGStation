import { spawn, type ChildProcess, type SpawnOptions } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import type { SceneTileManifest } from '../../operator/scene/SceneTileGenerator';

export interface OcrTileCue {
    positionMs: number;
    text: string;
}

export interface OcrTileAnalyzerOptions {
    ffmpeg: string;
    command: string;
    args: string[];
    tilePath: string;
    manifest: SceneTileManifest;
    workDirectory: string;
    timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 2 * 60 * 1000;
const STDERR_LIMIT = 8 * 1024;
const OUTPUT_LIMIT = 1024 * 1024;

type SpawnProcess = typeof spawn;
type SetPriority = (pid: number, priority: number) => void;

const setProcessPriority: SetPriority = (pid, priority) => {
    const processWithPriority = process as typeof process & { setPriority?: SetPriority };
    if (typeof processWithPriority.setPriority !== 'function') throw new Error('ProcessPriorityUnavailable');
    processWithPriority.setPriority.call(process, pid, priority);
};

/** Build an FFmpeg command that extracts exactly one upper or lower frame band. */
export function createOcrTileBandArgs(
    tilePath: string,
    outputPath: string,
    manifest: Pick<SceneTileManifest, 'frameWidth' | 'frameHeight' | 'columns'>,
    frameIndex: number,
    side: 'top' | 'bottom',
): string[] {
    const bandHeight = Math.max(1, Math.floor(manifest.frameHeight * 0.2));
    const column = frameIndex % manifest.columns;
    const row = Math.floor(frameIndex / manifest.columns);
    const x = column * manifest.frameWidth;
    const y = row * manifest.frameHeight + (side === 'bottom' ? manifest.frameHeight - bandHeight : 0);
    return [
        '-hide_banner',
        '-nostdin',
        '-loglevel',
        'error',
        '-i',
        tilePath,
        '-vf',
        `crop=${manifest.frameWidth}:${bandHeight}:${x}:${y}`,
        '-frames:v',
        '1',
        '-f',
        'image2',
        '-y',
        outputPath,
    ];
}

/** OCR only the top and bottom bands from each existing C2 contact sheet frame. */
export default class OcrTileAnalyzer {
    constructor(
        private readonly spawnProcess: SpawnProcess = spawn,
        private readonly setPriority: SetPriority = setProcessPriority,
        private readonly platform: NodeJS.Platform = process.platform,
    ) {}

    public async analyze(options: OcrTileAnalyzerOptions): Promise<OcrTileCue[]> {
        this.validate(options);
        const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
        if (Number.isFinite(timeoutMs) === false || timeoutMs <= 0) throw new Error('OcrTileInvalidTimeout');

        await fs.promises.mkdir(options.workDirectory, { recursive: true });
        const tempDirectory = await fs.promises.mkdtemp(path.join(options.workDirectory, 'ocr-tile-'));
        try {
            const result: OcrTileCue[] = [];
            for (let frameIndex = 0; frameIndex < options.manifest.frameCount; frameIndex++) {
                const bandTexts: string[] = [];
                for (const side of ['top', 'bottom'] as const) {
                    const inputPath = path.join(tempDirectory, `${frameIndex}-${side}.png`);
                    await this.run(
                        options.ffmpeg,
                        createOcrTileBandArgs(options.tilePath, inputPath, options.manifest, frameIndex, side),
                        timeoutMs,
                        false,
                    );
                    const outputPath = path.join(tempDirectory, `${frameIndex}-${side}.txt`);
                    const ocrArgs = options.args.map(arg =>
                        arg.replace(/%INPUT%/g, inputPath).replace(/%OUTPUT%/g, outputPath),
                    );
                    const stdout = await this.run(options.command, ocrArgs, timeoutMs, true);
                    let text = stdout;
                    if (text.trim().length === 0) {
                        try {
                            text = await fs.promises.readFile(outputPath, 'utf8');
                        } catch (err) {
                            if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
                        }
                    }
                    const normalized = normalizeOcrText(text);
                    if (normalized.length > 0 && bandTexts.includes(normalized) === false) bandTexts.push(normalized);
                }
                if (bandTexts.length > 0) {
                    const timestamp =
                        options.manifest.timestamps[frameIndex] ?? frameIndex * options.manifest.intervalSeconds;
                    result.push({ positionMs: Math.max(0, Math.round(timestamp * 1000)), text: bandTexts.join('\n') });
                }
            }
            return result;
        } finally {
            await fs.promises.rm(tempDirectory, { recursive: true, force: true });
        }
    }

    private validate(options: OcrTileAnalyzerOptions): void {
        if (options.ffmpeg.trim().length === 0 || options.command.trim().length === 0) {
            throw new Error('OcrTileCommandRequired');
        }
        if (Array.isArray(options.args) === false || options.args.some(arg => typeof arg !== 'string')) {
            throw new Error('OcrTileArgsInvalid');
        }
        const manifest = options.manifest;
        if (
            Number.isSafeInteger(manifest.frameWidth) === false ||
            manifest.frameWidth <= 0 ||
            Number.isSafeInteger(manifest.frameHeight) === false ||
            manifest.frameHeight <= 0 ||
            Number.isSafeInteger(manifest.columns) === false ||
            manifest.columns <= 0 ||
            Number.isSafeInteger(manifest.rows) === false ||
            manifest.rows <= 0 ||
            Number.isSafeInteger(manifest.frameCount) === false ||
            manifest.frameCount <= 0 ||
            manifest.frameCount > manifest.columns * manifest.rows ||
            manifest.timestamps.length < manifest.frameCount ||
            manifest.timestamps.slice(0, manifest.frameCount).some(timestamp => Number.isFinite(timestamp) === false)
        ) {
            throw new Error('OcrTileManifestInvalid');
        }
        if (path.resolve(options.tilePath) === path.resolve(options.workDirectory)) {
            throw new Error('OcrTileWorkDirectoryInvalid');
        }
    }

    private run(command: string, args: string[], timeoutMs: number, captureStdout: boolean): Promise<string> {
        return new Promise((resolve, reject) => {
            let child: ChildProcess;
            try {
                const spawnOptions: SpawnOptions = {
                    shell: false,
                    windowsHide: true,
                    stdio: captureStdout ? ['ignore', 'pipe', 'pipe'] : ['ignore', 'ignore', 'pipe'],
                };
                child = this.spawnProcess(command, args, spawnOptions);
            } catch (err) {
                reject(err);
                return;
            }

            let settled = false;
            let timedOut = false;
            let outputTooLarge = false;
            let stderr = '';
            let stdout = '';
            const finish = (error?: Error): void => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                if (error !== undefined) reject(error);
                else resolve(stdout);
            };
            const timer = setTimeout(() => {
                timedOut = true;
                try {
                    child.kill('SIGKILL');
                } catch (_err) {
                    // Keep the queue held until close; releasing here could overlap a still-running process.
                }
            }, timeoutMs);

            if (child.pid !== undefined) {
                try {
                    this.setPriority(child.pid, this.platform === 'win32' ? 19 : 10);
                } catch (_err) {
                    // Best effort: a missing privilege must not affect recording.
                }
            }

            child.stdout?.on('data', chunk => {
                if (captureStdout === false) return;
                stdout += String(chunk);
                if (Buffer.byteLength(stdout, 'utf8') > OUTPUT_LIMIT && outputTooLarge === false) {
                    outputTooLarge = true;
                    try {
                        child.kill('SIGKILL');
                    } catch (_err) {
                        // Keep the queue held until close even if the operating system rejects the signal.
                    }
                }
            });
            child.stderr?.on('data', chunk => {
                stderr = `${stderr}${String(chunk)}`.slice(-STDERR_LIMIT);
            });
            child.once('error', err => finish(timedOut ? new Error('OcrTileProcessTimeout') : err));
            child.once('close', (code, signal) => {
                if (timedOut) {
                    finish(new Error('OcrTileProcessTimeout'));
                    return;
                }
                if (outputTooLarge) {
                    finish(new Error('OcrTileOutputTooLarge'));
                    return;
                }
                if (code === 0) {
                    finish();
                    return;
                }
                finish(new Error(`OcrTileProcessExit:${String(code)}:${String(signal)}:${stderr}`));
            });
        });
    }
}

function normalizeOcrText(value: string): string {
    return value
        .replace(/\r\n?/g, '\n')
        .split('\n')
        .map(line => line.trim())
        .filter(line => line.length > 0)
        .join(' ');
}
