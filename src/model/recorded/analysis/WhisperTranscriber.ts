import { spawn, type ChildProcess, type SpawnOptions } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

export interface WhisperTranscriptionOptions {
    ffmpeg: string;
    command: string;
    args: string[];
    inputPath: string;
    workDir: string;
    /** Audio stream selection for multi-service recordings; defaults to the first audio stream. */
    audioMapArgs?: string[];
    timeoutMs?: number;
}

export interface TranscriptionCue {
    positionMs: number;
    text: string;
}

type SpawnProcess = typeof spawn;
type SetPriority = (pid: number, priority: number) => void;

const DEFAULT_TIMEOUT_MS = 6 * 60 * 60 * 1000;
const MAX_STDOUT_BYTES = 1024 * 1024;
const MAX_STDERR_BYTES = 16 * 1024;
const MAX_SRT_BYTES = 64 * 1024 * 1024;

const setProcessPriority: SetPriority = (pid, priority) => {
    const processWithPriority = process as typeof process & { setPriority?: SetPriority };
    if (typeof processWithPriority.setPriority !== 'function') throw new Error('ProcessPriorityUnavailable');
    processWithPriority.setPriority.call(process, pid, priority);
};

function parseTimestamp(value: string): number | null {
    const match = /^(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})$/.exec(value.trim());
    if (match === null) return null;
    const hours = Number(match[1]);
    const minutes = Number(match[2]);
    const seconds = Number(match[3]);
    const fraction = Number(match[4].padEnd(3, '0'));
    if (minutes > 59 || seconds > 59) return null;
    return ((hours * 60 + minutes) * 60 + seconds) * 1000 + fraction;
}

/** Parse SRT cues while removing markup and duplicate/empty entries. */
export function parseSrtCues(srt: string): TranscriptionCue[] {
    const normalized = srt.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    const cues: TranscriptionCue[] = [];
    const seen = new Set<string>();
    for (const block of normalized.split(/\n\s*\n+/)) {
        const lines = block.split('\n');
        const timingIndex = lines.findIndex(line => line.includes('-->'));
        if (timingIndex < 0) continue;
        const timing =
            /^\s*(\d{1,2}:\d{2}:\d{2}[,.]\d{1,3})\s+-->\s+(\d{1,2}:\d{2}:\d{2}[,.]\d{1,3})(?:\s+.*)?\s*$/.exec(
                lines[timingIndex],
            );
        if (timing === null) continue;
        const positionMs = parseTimestamp(timing[1]);
        if (positionMs === null) continue;
        const text = lines
            .slice(timingIndex + 1)
            .join('\n')
            .replace(/\{\\[^}]*\}/g, '')
            .replace(/<[^>]*>/g, '')
            .replace(/\\N/g, '\n')
            .trim();
        if (text.length === 0) continue;
        const key = `${positionMs}\u0000${text}`;
        if (seen.has(key)) continue;
        seen.add(key);
        cues.push({ positionMs, text });
    }
    return cues;
}

/** Extract local audio and call an administrator-configured Whisper executable. */
export default class WhisperTranscriber {
    constructor(
        private readonly spawnProcess: SpawnProcess = spawn,
        private readonly setPriority: SetPriority = setProcessPriority,
        private readonly platform: NodeJS.Platform = process.platform,
    ) {}

    public async transcribe(options: WhisperTranscriptionOptions): Promise<TranscriptionCue[]> {
        const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
        if (Number.isFinite(timeoutMs) === false || timeoutMs <= 0) throw new Error('WhisperInvalidTimeout');
        if (options.command.trim().length === 0) throw new Error('WhisperCommandIsEmpty');
        if (Array.isArray(options.args) === false) throw new Error('WhisperArgsMustBeArray');

        await fs.promises.mkdir(options.workDir, { recursive: true });
        const tempDir = await fs.promises.mkdtemp(path.join(options.workDir, 'whisper-'));
        const inputPath = path.join(tempDir, 'audio.wav');
        const outputBase = path.join(tempDir, 'audio');
        try {
            await this.run(
                options.ffmpeg,
                [
                    '-hide_banner',
                    '-nostdin',
                    '-loglevel',
                    'error',
                    '-i',
                    options.inputPath,
                    ...(options.audioMapArgs ?? ['-map', '0:a:0?']),
                    '-vn',
                    '-ac',
                    '1',
                    '-ar',
                    '16000',
                    '-c:a',
                    'pcm_s16le',
                    '-y',
                    inputPath,
                ],
                timeoutMs,
                'WhisperAudioExtract',
                true,
            );
            const args = options.args.map(arg =>
                arg.replace(/%INPUT%|%OUTPUT%/g, token => (token === '%INPUT%' ? inputPath : outputBase)),
            );
            await this.run(options.command, args, timeoutMs, 'WhisperCommand', true);

            const srtPath = `${outputBase}.srt`;
            const stat = await fs.promises.stat(srtPath).catch(() => null);
            if (stat === null || stat.isFile() === false) throw new Error('WhisperSrtMissing');
            if (stat.size > MAX_SRT_BYTES) throw new Error('WhisperSrtTooLarge');
            return parseSrtCues(await fs.promises.readFile(srtPath, 'utf8'));
        } finally {
            await fs.promises.rm(tempDir, { recursive: true, force: true });
        }
    }

    private run(
        command: string,
        args: string[],
        timeoutMs: number,
        errorPrefix: string,
        lowerPriority: boolean,
    ): Promise<void> {
        return new Promise((resolve, reject) => {
            let child: ChildProcess;
            try {
                const spawnOptions: SpawnOptions = {
                    shell: false,
                    windowsHide: true,
                    stdio: ['ignore', 'pipe', 'pipe'],
                };
                child = this.spawnProcess(command, args, spawnOptions);
            } catch (err) {
                reject(err);
                return;
            }

            let settled = false;
            let timedOut = false;
            let tooMuchOutput = false;
            let stdoutBytes = 0;
            let stderr = '';
            const finish = (error?: Error): void => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                if (error !== undefined) reject(error);
                else resolve();
            };
            const timer = setTimeout(() => {
                timedOut = true;
                try {
                    child.kill('SIGKILL');
                } catch (_err) {
                    // Keep waiting for close even if the operating system rejects the signal.
                }
            }, timeoutMs);

            if (lowerPriority === true && child.pid !== undefined) {
                try {
                    this.setPriority(child.pid, this.platform === 'win32' ? 19 : 10);
                } catch (_err) {
                    // Lowering priority is best effort; a permission failure must not block indexing.
                }
            }

            child.stdout?.on('data', chunk => {
                stdoutBytes += Buffer.byteLength(chunk);
                if (stdoutBytes > MAX_STDOUT_BYTES && tooMuchOutput === false) {
                    tooMuchOutput = true;
                    try {
                        child.kill('SIGKILL');
                    } catch (_err) {
                        // Keep waiting for close before releasing the serialized analysis queue.
                    }
                }
            });
            child.stderr?.on('data', chunk => {
                stderr = `${stderr}${String(chunk)}`.slice(-MAX_STDERR_BYTES);
            });
            child.once('error', err => finish(new Error(`${errorPrefix}Spawn:${err.message}`)));
            child.once('close', (code, signal) => {
                if (timedOut === true) {
                    finish(new Error(`${errorPrefix}Timeout`));
                    return;
                }
                if (tooMuchOutput === true) {
                    finish(new Error(`${errorPrefix}OutputTooLarge`));
                    return;
                }
                if (code === 0) {
                    finish();
                    return;
                }
                finish(new Error(`${errorPrefix}Exit:${String(code)}:${String(signal)}:${stderr}`));
            });
        });
    }
}
