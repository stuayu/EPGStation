import { randomUUID } from 'crypto';
import { inject, injectable } from 'inversify';
import * as apid from '../../../../api';
import Recorded from '../../../db/entities/Recorded';
import IConfiguration from '../../IConfiguration';
import ILogger from '../../ILogger';
import ILoggerModel from '../../ILoggerModel';
import IRecordedDB from '../../db/IRecordedDB';
import IReserveDB from '../../db/IReserveDB';
import IThumbnailManageModel from '../../operator/thumbnail/IThumbnailManageModel';
import IVideoFileDB from '../../db/IVideoFileDB';
import IVideoUtil from '../../api/video/IVideoUtil';
import {
    HeavyAnalysisKind,
    getHeavyAnalysisBenchmarkPath,
    isHeavyAnalysisBenchmarkPassed,
    isWithinHeavyAnalysisWindow,
    recordHeavyAnalysisBenchmark,
} from './HeavyAnalysisGate';
import HeavyAnalysisIndexJob from './HeavyAnalysisIndexJob';
import {
    HeavyAnalysisResourceSample,
    HeavyAnalysisResourceSampler,
    SystemHeavyAnalysisResourceSampler,
} from './HeavyAnalysisResourceSampler';

export interface HeavyAnalysisBenchmarkStatus {
    jobId: string;
    kind: HeavyAnalysisKind;
    recordedId: apid.RecordedId;
    status: 'queued' | 'running' | 'completed' | 'failed';
    programDurationMs: number;
    queuedAt: number;
    startedAt?: number;
    finishedAt?: number;
    elapsedMs?: number;
    passed?: boolean;
    /** Host-wide CPU utilization sampled during the benchmark. */
    cpuUtilizationAveragePercent?: number;
    cpuUtilizationMaxPercent?: number;
    /** NVIDIA GPU utilization; omitted when nvidia-smi is unavailable. */
    gpuUtilizationAveragePercent?: number;
    gpuUtilizationMaxPercent?: number;
    gpuUtilizationAvailable?: boolean;
}

interface PendingJob {
    key: string;
    kind: HeavyAnalysisKind;
    recordedId: apid.RecordedId;
    run: () => Promise<void>;
    ignoreWindow: boolean;
    timer?: NodeJS.Timeout;
    queued: boolean;
    lastBlockReason?: string;
}

const RETRY_INTERVAL_MS = 60 * 1000;
const MAX_STATUS_COUNT = 50;

/** D1/D2 share ThumbnailManageModel's single queue and defer while recording work is active or imminent. */
@injectable()
export default class HeavyAnalysisManageModel {
    private readonly pendingJobs = new Map<string, PendingJob>();
    private readonly benchmarkStatuses = new Map<string, HeavyAnalysisBenchmarkStatus>();
    private readonly config;
    private readonly benchmarkPath: string;
    private readonly indexJob: HeavyAnalysisIndexJob;
    private readonly logger: ILogger;
    private resourceSampler: HeavyAnalysisResourceSampler = new SystemHeavyAnalysisResourceSampler();
    private now: () => number = () => Date.now();

    constructor(
        @inject('IConfiguration') configuration: IConfiguration,
        @inject('IRecordedDB') private readonly recordedDB: IRecordedDB,
        @inject('IReserveDB') private readonly reserveDB: IReserveDB,
        @inject('IThumbnailManageModel') private readonly thumbnailManage: IThumbnailManageModel,
        @inject('ILoggerModel') loggerModel: ILoggerModel,
        @inject('IVideoFileDB') videoFileDB: IVideoFileDB,
        @inject('IVideoUtil') videoUtil: IVideoUtil,
    ) {
        this.config = configuration.getConfig();
        this.logger = loggerModel.getLogger();
        this.benchmarkPath = getHeavyAnalysisBenchmarkPath();
        this.indexJob = new HeavyAnalysisIndexJob(this.config, this.recordedDB, videoFileDB, videoUtil, this.logger);
    }

    /** Automatically schedule one enabled and benchmark-approved D1/D2 task after C2/C3 jobs. */
    public enqueue(kind: HeavyAnalysisKind, recordedId: apid.RecordedId): void {
        const task = this.config.heavyAnalysis?.[kind];
        if (task?.enabled !== true) return;
        if (isConfigured(task.command, task.args) === false) {
            this.logger.system.warn(`skip ${kind} analysis without a configured command: recordedId=${recordedId}`);
            return;
        }
        if (isHeavyAnalysisBenchmarkPassed(this.config, kind, this.benchmarkPath) === false) {
            this.logger.system.warn(
                `skip ${kind} analysis until a passing local benchmark is recorded: recordedId=${recordedId}`,
            );
            return;
        }
        const key = `automatic:${kind}:${recordedId}`;
        if (this.pendingJobs.has(key)) return;
        this.addPendingJob({
            key,
            kind,
            recordedId,
            queued: false,
            ignoreWindow: false,
            run: async () => {
                if (kind === 'd1') await this.indexJob.transcribe(recordedId);
                else await this.indexJob.recognizeTelops(recordedId);
            },
        });
    }

    /** Request a one-record local benchmark. The caller cannot supply or modify the external command. */
    public async startBenchmark(
        kind: HeavyAnalysisKind,
        recordedId: apid.RecordedId,
    ): Promise<HeavyAnalysisBenchmarkStatus> {
        const task = this.config.heavyAnalysis?.[kind];
        if (isConfigured(task?.command, task?.args) === false) throw new Error('HeavyAnalysisCommandIsNotConfigured');
        const recorded = await this.recordedDB.findId(recordedId);
        if (isCompletedRecording(recorded) === false) throw new Error('HeavyAnalysisRecordingIsNotCompleted');
        const duration =
            Number.isFinite(recorded.duration) && recorded.duration > 0
                ? recorded.duration
                : recorded.endAt - recorded.startAt;
        const programDurationMs = Math.max(0, duration);
        if (Number.isSafeInteger(programDurationMs) === false || programDurationMs <= 0) {
            throw new Error('HeavyAnalysisRecordingDurationIsInvalid');
        }

        const existing = [...this.benchmarkStatuses.values()].find(
            status =>
                status.kind === kind &&
                status.recordedId === recordedId &&
                status.status !== 'failed' &&
                status.status !== 'completed',
        );
        if (existing !== undefined) return { ...existing };

        const queuedAt = Date.now();
        const status: HeavyAnalysisBenchmarkStatus = {
            jobId: randomUUID(),
            kind,
            recordedId,
            status: 'queued',
            programDurationMs,
            queuedAt,
        };
        this.benchmarkStatuses.set(status.jobId, status);
        this.trimStatuses();
        this.addPendingJob({
            key: `benchmark:${status.jobId}`,
            kind,
            recordedId,
            queued: false,
            ignoreWindow: true,
            run: async () => {
                status.status = 'running';
                status.startedAt = Date.now();
                const started = process.hrtime.bigint();
                const cpuSamples: number[] = [];
                const gpuSamples: number[] = [];
                try {
                    this.resourceSampler.start((sample: HeavyAnalysisResourceSample) => {
                        if (sample.cpuPercent !== undefined) cpuSamples.push(sample.cpuPercent);
                        if (sample.gpuPercent !== undefined) gpuSamples.push(sample.gpuPercent);
                        status.gpuUtilizationAvailable = gpuSamples.length > 0;
                        this.applyUtilizationSummary(status, cpuSamples, gpuSamples);
                    });
                    if (kind === 'd1')
                        await this.indexJob.transcribe(recordedId, { persist: false, requireEligible: true });
                    else await this.indexJob.recognizeTelops(recordedId, { persist: false, requireEligible: true });
                    await this.resourceSampler.stop();
                    this.applyUtilizationSummary(status, cpuSamples, gpuSamples);
                    status.gpuUtilizationAvailable = gpuSamples.length > 0;
                    status.elapsedMs = Number((process.hrtime.bigint() - started) / 1000000n);
                    const passed = status.elapsedMs <= status.programDurationMs / 2;
                    const persisted = this.persistBenchmark(kind, status, passed);
                    status.passed = passed && persisted;
                    status.status = persisted ? 'completed' : 'failed';
                } catch (err: unknown) {
                    await this.resourceSampler.stop();
                    this.applyUtilizationSummary(status, cpuSamples, gpuSamples);
                    status.gpuUtilizationAvailable = gpuSamples.length > 0;
                    status.elapsedMs = Number((process.hrtime.bigint() - started) / 1000000n);
                    status.passed = false;
                    this.persistBenchmark(kind, status, false);
                    this.logger.system.error(
                        `${kind} benchmark failed: recordedId=${recordedId}, error=${safeErrorCode(err)}`,
                    );
                    status.status = 'failed';
                } finally {
                    await this.resourceSampler.stop();
                    status.finishedAt = Date.now();
                }
            },
        });
        return { ...status };
    }

    public getBenchmarkStatus(jobId: string): HeavyAnalysisBenchmarkStatus | null {
        const status = this.benchmarkStatuses.get(jobId);
        return status === undefined ? null : { ...status };
    }

    public clear(): void {
        for (const job of this.pendingJobs.values()) {
            if (job.timer !== undefined) clearTimeout(job.timer);
        }
        this.pendingJobs.clear();
    }

    private addPendingJob(job: PendingJob): void {
        this.pendingJobs.set(job.key, job);
        void this.attempt(job);
    }

    private async attempt(job: PendingJob): Promise<void> {
        if (this.pendingJobs.get(job.key) !== job || job.queued === true) return;
        let reason: string | null;
        try {
            reason = await this.getBlockReason(job.ignoreWindow);
        } catch (err: unknown) {
            reason = `recording gate query failed: ${safeErrorCode(err)}`;
        }
        if (reason !== null) {
            this.defer(job, reason);
            return;
        }

        job.queued = true;
        try {
            await this.thumbnailManage.enqueueAnalysisJob(async () => {
                const currentReason = await this.getBlockReason(job.ignoreWindow);
                if (currentReason !== null) {
                    job.queued = false;
                    this.defer(job, currentReason);
                    return;
                }
                if (this.pendingJobs.get(job.key) !== job) return;
                await job.run();
            });
            if (job.queued === true) this.pendingJobs.delete(job.key);
        } catch (err: unknown) {
            this.pendingJobs.delete(job.key);
            this.logger.system.error(
                `${job.kind} analysis failed: recordedId=${job.recordedId}, error=${safeErrorCode(err)}`,
            );
            const benchmarkId = job.key.startsWith('benchmark:') ? job.key.slice('benchmark:'.length) : undefined;
            if (benchmarkId !== undefined) {
                const status = this.benchmarkStatuses.get(benchmarkId);
                if (status !== undefined && status.status === 'queued') {
                    status.status = 'failed';
                    status.finishedAt = Date.now();
                    status.passed = false;
                }
            }
        }
    }

    private defer(job: PendingJob, reason: string): void {
        if (this.pendingJobs.get(job.key) !== job || job.timer !== undefined) return;
        if (job.lastBlockReason !== reason) {
            this.logger.system.debug(`defer ${job.kind} analysis (${reason}): recordedId=${job.recordedId}`);
            job.lastBlockReason = reason;
        }
        job.timer = setTimeout(() => {
            job.timer = undefined;
            void this.attempt(job);
        }, RETRY_INTERVAL_MS);
        job.timer.unref?.();
    }

    private async getBlockReason(ignoreWindow: boolean): Promise<string | null> {
        const heavy = this.config.heavyAnalysis;
        if (ignoreWindow === false && isWithinHeavyAnalysisWindow(new Date(this.now()), heavy) === false) {
            return 'outside configured time window';
        }
        const maxActiveRecordings = boundedInteger(heavy?.maxActiveRecordings, 0, 0, 16);
        const [activeRecordings] = await this.recordedDB.findAll(
            { isHalfWidth: false, isRecording: true },
            { isNeedVideoFiles: false, isNeedThumbnails: false, isNeedsDropLog: false, isNeedTags: false },
        );
        if (activeRecordings.length > maxActiveRecordings) {
            return `active recordings ${activeRecordings.length} exceed limit ${maxActiveRecordings}`;
        }

        const guardMinutes = boundedInteger(heavy?.recordingStartGuardMinutes, 15, 0, 180);
        if (guardMinutes > 0) {
            const nowMs = this.now();
            const upcoming = await this.reserveDB.findTimeRanges({
                times: [{ startAt: nowMs, endAt: nowMs + guardMinutes * 60 * 1000 }],
                hasSkip: false,
                hasConflict: false,
                hasOverlap: false,
            });
            if (upcoming.length > 0) return 'a recording is starting soon';
        }
        return null;
    }

    private trimStatuses(): void {
        while (this.benchmarkStatuses.size > MAX_STATUS_COUNT) {
            const oldestComplete = [...this.benchmarkStatuses.values()].find(
                status => status.status === 'failed' || status.status === 'completed',
            );
            if (oldestComplete === undefined) return;
            this.benchmarkStatuses.delete(oldestComplete.jobId);
        }
    }

    private persistBenchmark(kind: HeavyAnalysisKind, status: HeavyAnalysisBenchmarkStatus, passed: boolean): boolean {
        try {
            recordHeavyAnalysisBenchmark(
                this.config,
                kind,
                {
                    elapsedMs: status.elapsedMs ?? 0,
                    programDurationMs: status.programDurationMs,
                    passed,
                    testedAt: Date.now(),
                    cpuUtilizationAveragePercent: status.cpuUtilizationAveragePercent,
                    cpuUtilizationMaxPercent: status.cpuUtilizationMaxPercent,
                    gpuUtilizationAveragePercent: status.gpuUtilizationAveragePercent,
                    gpuUtilizationMaxPercent: status.gpuUtilizationMaxPercent,
                    gpuUtilizationAvailable: status.gpuUtilizationAvailable,
                },
                this.benchmarkPath,
            );
            return true;
        } catch (err: unknown) {
            this.logger.system.error(`${kind} benchmark result could not be stored: error=${safeErrorCode(err)}`);
            return false;
        }
    }

    private applyUtilizationSummary(
        status: HeavyAnalysisBenchmarkStatus,
        cpuSamples: number[],
        gpuSamples: number[],
    ): void {
        if (cpuSamples.length > 0) {
            status.cpuUtilizationAveragePercent = average(cpuSamples);
            status.cpuUtilizationMaxPercent = Math.max(...cpuSamples);
        }
        if (gpuSamples.length > 0) {
            status.gpuUtilizationAveragePercent = average(gpuSamples);
            status.gpuUtilizationMaxPercent = Math.max(...gpuSamples);
        }
    }
}

const average = (values: number[]): number => values.reduce((sum, value) => sum + value, 0) / values.length;

export const isCompletedRecording = (
    recorded: Pick<Recorded, 'isRecording' | 'recordingStatus'> | null,
): recorded is Recorded =>
    recorded !== null && recorded.isRecording === false && recorded.recordingStatus === 'completed';

const isConfigured = (command: unknown, args: unknown): boolean =>
    typeof command === 'string' &&
    command.trim().length > 0 &&
    Array.isArray(args) &&
    args.every(arg => typeof arg === 'string');

const boundedInteger = (value: number | undefined, fallback: number, min: number, max: number): number => {
    if (typeof value !== 'number' || Number.isFinite(value) === false) return fallback;
    return Math.max(min, Math.min(max, Math.trunc(value)));
};

const safeErrorCode = (err: unknown): string => {
    const message = err instanceof Error ? err.message : 'UnknownError';
    return (
        message
            .split(':', 1)[0]
            .replace(/[^a-zA-Z0-9_-]/g, '')
            .slice(0, 80) || 'AnalysisFailed'
    );
};
