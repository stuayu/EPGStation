import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import IConfigFile, { HeavyAnalysisConfig, HeavyAnalysisTaskConfig } from '../../IConfigFile';

export type HeavyAnalysisKind = 'd1' | 'd2';

export const getHeavyAnalysisBenchmarkPath = (): string =>
    path.join(__dirname, '..', '..', '..', '..', 'data', 'd12-analysis-benchmark.json');

interface HeavyAnalysisBenchmarkResult {
    signature: string;
    elapsedMs: number;
    programDurationMs: number;
    passed: boolean;
    testedAt: number;
    cpuUtilizationAveragePercent?: number;
    cpuUtilizationMaxPercent?: number;
    gpuUtilizationAveragePercent?: number;
    gpuUtilizationMaxPercent?: number;
    gpuUtilizationAvailable?: boolean;
}

interface HeavyAnalysisBenchmarkFile {
    version: 1;
    results: Partial<Record<HeavyAnalysisKind, HeavyAnalysisBenchmarkResult>>;
}

export const getHeavyAnalysisTaskConfig = (
    config: IConfigFile,
    kind: HeavyAnalysisKind,
): HeavyAnalysisTaskConfig | undefined => config.heavyAnalysis?.[kind];

/** Store only a digest of executable settings so command paths or model options are not copied into benchmark data. */
export const getHeavyAnalysisSignature = (config: IConfigFile, kind: HeavyAnalysisKind): string => {
    const heavy = config.heavyAnalysis;
    const task = getHeavyAnalysisTaskConfig(config, kind);
    return crypto
        .createHash('sha256')
        .update(
            JSON.stringify({
                ffmpeg: config.ffmpeg,
                command: task?.command ?? '',
                args: task?.args ?? [],
                genres: kind === 'd2' ? (heavy?.d2?.programGenres ?? [0, 2]) : undefined,
            }),
        )
        .digest('hex');
};

export const isHeavyAnalysisBenchmarkPassed = (
    config: IConfigFile,
    kind: HeavyAnalysisKind,
    filePath: string,
): boolean => {
    try {
        const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<HeavyAnalysisBenchmarkFile>;
        const result = parsed.version === 1 ? parsed.results?.[kind] : undefined;
        return (
            result?.signature === getHeavyAnalysisSignature(config, kind) &&
            result.passed === true &&
            Number.isSafeInteger(result.elapsedMs) &&
            Number.isSafeInteger(result.programDurationMs) &&
            result.elapsedMs >= 0 &&
            result.programDurationMs > 0 &&
            result.elapsedMs <= result.programDurationMs / 2
        );
    } catch (_err: unknown) {
        return false;
    }
};

export const recordHeavyAnalysisBenchmark = (
    config: IConfigFile,
    kind: HeavyAnalysisKind,
    result: Omit<HeavyAnalysisBenchmarkResult, 'signature'>,
    filePath: string,
): void => {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const releaseLock = acquireBenchmarkFileLock(`${filePath}.lock`);
    try {
        let previous: HeavyAnalysisBenchmarkFile = { version: 1, results: {} };
        try {
            const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<HeavyAnalysisBenchmarkFile>;
            if (parsed.version === 1 && typeof parsed.results === 'object' && parsed.results !== null) {
                previous = { version: 1, results: parsed.results };
            }
        } catch (_err: unknown) {
            // A missing or malformed benchmark file is replaced with a fresh result for this one feature.
        }
        previous.results[kind] = { ...result, signature: getHeavyAnalysisSignature(config, kind) };
        const temporaryPath = `${filePath}.${process.pid}.${crypto.randomUUID()}.tmp`;
        try {
            fs.writeFileSync(temporaryPath, `${JSON.stringify(previous, null, 2)}\n`, {
                encoding: 'utf8',
                mode: 0o600,
            });
            fs.renameSync(temporaryPath, filePath);
        } finally {
            fs.rmSync(temporaryPath, { force: true });
        }
    } finally {
        releaseLock();
    }
};

/** Serialize read/modify/rename across Operator and standalone CLI processes. */
const acquireBenchmarkFileLock = (lockPath: string): (() => void) => {
    const startedAt = Date.now();
    const token = JSON.stringify({ pid: process.pid, token: crypto.randomUUID(), createdAt: startedAt });
    const waitCell = new Int32Array(new SharedArrayBuffer(4));
    let fd: number;
    for (;;) {
        try {
            fd = fs.openSync(lockPath, 'wx', 0o600);
            fs.writeFileSync(fd, token, 'utf8');
            break;
        } catch (err: unknown) {
            if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
            removeStaleBenchmarkLock(lockPath);
            if (Date.now() - startedAt > 30_000) throw new Error('HeavyAnalysisBenchmarkFileLockTimeout');
            Atomics.wait(waitCell, 0, 0, 20);
        }
    }
    return () => {
        try {
            fs.closeSync(fd);
        } catch (_err: unknown) {
            // A failed close leaves a stale lock that the next writer can remove by PID.
        }
        try {
            if (fs.readFileSync(lockPath, 'utf8') === token) fs.unlinkSync(lockPath);
        } catch (_err: unknown) {
            // Lock cleanup is best effort; stale locks are removed by the next writer.
        }
    };
};

const removeStaleBenchmarkLock = (lockPath: string): void => {
    try {
        const text = fs.readFileSync(lockPath, 'utf8');
        let pid: number | undefined;
        try {
            const parsed = JSON.parse(text) as { pid?: unknown };
            if (Number.isSafeInteger(parsed.pid) && (parsed.pid as number) > 0) pid = parsed.pid as number;
        } catch (_err: unknown) {
            // A creator may have opened the lock just before writing its token. Wait for it to finish.
        }
        if (pid !== undefined) {
            try {
                process.kill(pid, 0);
                return;
            } catch (err: unknown) {
                if ((err as NodeJS.ErrnoException).code !== 'ESRCH') return;
            }
        } else {
            const stat = fs.statSync(lockPath);
            if (Date.now() - stat.mtimeMs < 5000) return;
        }
        fs.unlinkSync(lockPath);
    } catch (err: unknown) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
};

export const isWithinHeavyAnalysisWindow = (now: Date, config?: HeavyAnalysisConfig): boolean => {
    const start = parseClock(config?.windowStart ?? '01:00');
    const end = parseClock(config?.windowEnd ?? '06:00');
    if (start === null || end === null) return false;
    if (start === end) return true;
    const current = now.getHours() * 60 + now.getMinutes();
    return start < end ? current >= start && current < end : current >= start || current < end;
};

const parseClock = (value: string): number | null => {
    const match = /^(\d{2}):(\d{2})$/.exec(value);
    if (match === null) return null;
    const hours = Number(match[1]);
    const minutes = Number(match[2]);
    return hours <= 23 && minutes <= 59 ? hours * 60 + minutes : null;
};
