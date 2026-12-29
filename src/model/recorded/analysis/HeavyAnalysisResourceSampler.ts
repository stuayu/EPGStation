import { spawn, type ChildProcess } from 'child_process';
import * as os from 'os';

export interface HeavyAnalysisResourceSample {
    cpuPercent?: number;
    gpuPercent?: number;
}

export interface HeavyAnalysisResourceSampler {
    start(onSample: (sample: HeavyAnalysisResourceSample) => void): void;
    stop(): Promise<void>;
}

const SAMPLE_INTERVAL_MS = 2000;
const NVIDIA_SMI_TIMEOUT_MS = 1000;
const MAX_NVIDIA_OUTPUT_BYTES = 4096;

/** Samples host-wide CPU and the maximum utilization reported across NVIDIA GPUs. */
export class SystemHeavyAnalysisResourceSampler implements HeavyAnalysisResourceSampler {
    private timer?: NodeJS.Timeout;
    private previousCpuTimes?: CpuTimes;
    private pendingSample?: Promise<void>;
    private stopSampleCallback?: (sample: HeavyAnalysisResourceSample) => void;
    private stopped = false;

    public start(onSample: (sample: HeavyAnalysisResourceSample) => void): void {
        this.previousCpuTimes = readCpuTimes();
        this.stopped = false;
        this.timer = setInterval(() => this.sample(onSample), SAMPLE_INTERVAL_MS);
        this.timer.unref?.();
        this.sample(onSample, false);
    }

    public async stop(): Promise<void> {
        if (this.stopped) return;
        if (this.timer !== undefined) clearInterval(this.timer);
        this.timer = undefined;
        await this.pendingSample;
        const currentCpuTimes = readCpuTimes();
        const cpuPercent = getCpuPercent(this.previousCpuTimes, currentCpuTimes);
        this.previousCpuTimes = currentCpuTimes;
        this.stopSampleCallback?.({ cpuPercent });
        this.stopped = true;
    }

    private sample(onSample: (sample: HeavyAnalysisResourceSample) => void, includeCpu = true): void {
        if (this.stopped || this.pendingSample !== undefined) return;
        this.stopSampleCallback = onSample;
        let cpuPercent: number | undefined;
        if (includeCpu) {
            const currentCpuTimes = readCpuTimes();
            cpuPercent = getCpuPercent(this.previousCpuTimes, currentCpuTimes);
            this.previousCpuTimes = currentCpuTimes;
        }
        this.pendingSample = getNvidiaGpuUtilization()
            .then(gpuPercent => {
                if (this.stopped === false)
                    onSample({
                        ...(cpuPercent === undefined ? {} : { cpuPercent }),
                        ...(gpuPercent === undefined ? {} : { gpuPercent }),
                    });
            })
            .finally(() => {
                this.pendingSample = undefined;
            });
    }
}

interface CpuTimes {
    idle: number;
    total: number;
}

const readCpuTimes = (): CpuTimes => {
    const cpus = os.cpus();
    let idle = 0;
    let total = 0;
    for (const cpu of cpus) {
        idle += cpu.times.idle;
        total += cpu.times.user + cpu.times.nice + cpu.times.sys + cpu.times.irq + cpu.times.idle;
    }
    return { idle, total };
};

const getCpuPercent = (previous: CpuTimes | undefined, current: CpuTimes): number => {
    if (previous === undefined) return 0;
    const totalDelta = current.total - previous.total;
    if (totalDelta <= 0) return 0;
    return clampPercent(((totalDelta - (current.idle - previous.idle)) / totalDelta) * 100);
};

export const getNvidiaGpuUtilization = (
    spawnProcess: typeof spawn = spawn,
    timeoutMs: number = NVIDIA_SMI_TIMEOUT_MS,
): Promise<number | undefined> =>
    new Promise(resolve => {
        let child: ChildProcess;
        try {
            child = spawnProcess('nvidia-smi', ['--query-gpu=utilization.gpu', '--format=csv,noheader,nounits'], {
                shell: false,
                windowsHide: true,
                stdio: ['ignore', 'pipe', 'ignore'],
            });
        } catch (_err: unknown) {
            resolve(undefined);
            return;
        }

        let stdout = '';
        let failed = false;
        let settled = false;
        const finish = (value?: number): void => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve(value);
        };
        const timer = setTimeout(() => {
            failed = true;
            try {
                child.kill('SIGKILL');
            } catch (_err: unknown) {
                finish(undefined);
            }
        }, timeoutMs);
        child.stdout?.on('data', chunk => {
            stdout += String(chunk);
            if (Buffer.byteLength(stdout, 'utf8') > MAX_NVIDIA_OUTPUT_BYTES) {
                failed = true;
                try {
                    child.kill('SIGKILL');
                } catch (_err: unknown) {
                    finish(undefined);
                }
            }
        });
        child.on('error', () => {
            failed = true;
        });
        child.on('close', code => {
            if (failed || code !== 0) {
                finish(undefined);
                return;
            }
            const values = stdout
                .split(/\r?\n/)
                .map(value => value.trim())
                .filter(value => value.length > 0)
                .map(Number);
            if (values.length === 0 || values.some(value => Number.isFinite(value) === false)) {
                finish(undefined);
                return;
            }
            finish(clampPercent(Math.max(...values)));
        });
    });

const clampPercent = (value: number): number => Math.max(0, Math.min(100, value));
