import { inject, injectable } from 'inversify';
import * as fs from 'fs';
import * as path from 'path';
import * as apid from '../../../../api';
import Recorded from '../../../db/entities/Recorded';
import IRecordedDB from '../../db/IRecordedDB';
import IVideoFileDB from '../../db/IVideoFileDB';
import IConfiguration from '../../IConfiguration';
import ILogger from '../../ILogger';
import ILoggerModel from '../../ILoggerModel';
import IVideoUtil from '../../api/video/IVideoUtil';
import IThumbnailManageModel from '../../operator/thumbnail/IThumbnailManageModel';
import { getSceneTileManifestPath } from '../../operator/scene/SceneTileGenerator';
import { isWithinHeavyAnalysisWindow } from './HeavyAnalysisGate';
import { isCompletedRecording } from '../RecordingEligibility';
import CaptionIndexJob from '../caption/CaptionIndexJob';
import { hasCaptionSource } from '../caption/CaptionIndexDB';

type ArtifactStatus = 'completed' | 'failed';

interface AnalysisBackfillRecordingState {
    subtitle?: ArtifactStatus;
    sceneTile?: ArtifactStatus;
    attemptedNight?: string;
}

interface AnalysisBackfillState {
    version: 1;
    nightKey: string;
    attemptedCount: number;
    records: Record<string, AnalysisBackfillRecordingState>;
}

interface Candidate {
    recorded: Recorded;
    needsSubtitle: boolean;
    needsSceneTile: boolean;
}

const DEFAULT_MAX_PER_NIGHT = 20;
const CANDIDATE_PAGE_SIZE = 100;
const TICK_INTERVAL_MS = 60 * 1000;

/** Run missing historical subtitle and scene indexes a little at a time during a configured night window. */
@injectable()
export default class AnalysisBackfillManageModel {
    private timer: NodeJS.Timeout | null = null;
    private stopped = false;
    private running = false;
    private state: AnalysisBackfillState | null = null;
    private stateLoading: Promise<void> | null = null;

    constructor(
        @inject('IConfiguration') private readonly configuration: IConfiguration,
        @inject('IRecordedDB') private readonly recordedDB: IRecordedDB,
        @inject('IVideoFileDB') private readonly videoFileDB: IVideoFileDB,
        @inject('IVideoUtil') private readonly videoUtil: IVideoUtil,
        @inject('IThumbnailManageModel') private readonly thumbnailManage: IThumbnailManageModel,
        @inject('ILoggerModel') loggerModel: ILoggerModel,
        private readonly now: () => Date = () => new Date(),
        private readonly scheduleInterval: (callback: () => void, ms: number) => NodeJS.Timeout = setInterval,
        private readonly cancelInterval: (timer: NodeJS.Timeout) => void = clearInterval,
    ) {
        this.logger = loggerModel.getLogger();
    }

    private readonly logger: ILogger;
    // app_setting は設定 API が全件を返すため、件数が増え続ける処理記録はファイルに置く
    private statePath = path.join(__dirname, '..', '..', '..', '..', 'data', 'analysis-backfill.json');

    /** Start polling; settings are read on each tick so config.yml and GUI changes take effect without restart. */
    public start(): void {
        if (this.timer !== null) return;
        this.stopped = false;
        this.timer = this.scheduleInterval(() => void this.runOnce(), TICK_INTERVAL_MS);
        this.timer.unref?.();
        void this.runOnce();
    }

    /** Clear the owned timer and prevent later queue stages from starting. */
    public stop(): void {
        this.stopped = true;
        if (this.timer !== null) this.cancelInterval(this.timer);
        this.timer = null;
    }

    /** Run one candidate so the scheduler and the queue handoff can be tested with a fixed clock. */
    public async runOnce(): Promise<void> {
        if (this.stopped || this.running) return;
        this.running = true;
        try {
            const config = this.configuration.getConfig().analysisBackfill;
            if (config?.enabled !== true || isWithinAnalysisBackfillWindow(this.now(), config) === false) return;
            await this.loadState();
            const nightKey = getNightKey(this.now(), config.windowStart ?? '02:00', config.windowEnd ?? '05:00');
            this.resetNightIfNeeded(nightKey);
            if (this.state!.attemptedCount >= normalizeMaxPerNight(config.maxPerNight)) return;
            const candidate = await this.findCandidate();
            if (candidate === null || this.stopped) return;

            const captionJob = this.createCaptionIndexJob();
            if (candidate.needsSubtitle) {
                try {
                    const started = await captionJob.enqueueAndWait(candidate.recorded.id, () =>
                        this.canStart(candidate.recorded.id),
                    );
                    if (started === false) return;
                    const recordingState = this.getRecordingState(candidate.recorded.id);
                    recordingState.subtitle = 'completed';
                    this.state!.records[String(candidate.recorded.id)] = recordingState;
                    await this.persistState();
                } catch (err: unknown) {
                    const recordingState = this.getRecordingState(candidate.recorded.id);
                    recordingState.subtitle = 'failed';
                    this.state!.records[String(candidate.recorded.id)] = recordingState;
                    await this.persistState();
                    this.logger.system.error(
                        `analysis backfill subtitle failed: recordedId=${candidate.recorded.id}, error=${safeErrorCode(err)}`,
                    );
                }
            }
            if (candidate.needsSceneTile && this.stopped === false) {
                try {
                    const started = await this.thumbnailManage.addSceneTileAndWait(candidate.recorded.id, () =>
                        this.canStart(candidate.recorded.id),
                    );
                    if (started === false) return;
                    const recordingState = this.getRecordingState(candidate.recorded.id);
                    recordingState.sceneTile = 'completed';
                    this.state!.records[String(candidate.recorded.id)] = recordingState;
                    await this.persistState();
                } catch (err: unknown) {
                    const recordingState = this.getRecordingState(candidate.recorded.id);
                    recordingState.sceneTile = 'failed';
                    this.state!.records[String(candidate.recorded.id)] = recordingState;
                    await this.persistState();
                    this.logger.system.error(
                        `analysis backfill scene tile failed: recordedId=${candidate.recorded.id}, error=${safeErrorCode(err)}`,
                    );
                }
            }
        } catch (err: unknown) {
            this.logger.system.error(`analysis backfill tick failed: ${safeErrorCode(err)}`);
        } finally {
            this.running = false;
        }
    }

    private async canStart(recordedId: apid.RecordedId): Promise<boolean> {
        if (this.stopped) return false;
        const config = this.configuration.getConfig().analysisBackfill;
        if (config?.enabled !== true || isWithinAnalysisBackfillWindow(this.now(), config) === false) return false;
        if (await this.hasActiveRecordings()) return false;
        if (this.stopped) return false;

        const nightKey = getNightKey(this.now(), config.windowStart ?? '02:00', config.windowEnd ?? '05:00');
        this.resetNightIfNeeded(nightKey);
        const recordingState = this.getRecordingState(recordedId);
        if (recordingState.attemptedNight !== nightKey) {
            const maxPerNight = normalizeMaxPerNight(config.maxPerNight);
            if (this.state!.attemptedCount >= maxPerNight) return false;
            recordingState.attemptedNight = nightKey;
            this.state!.records[String(recordedId)] = recordingState;
            this.state!.attemptedCount++;
            await this.persistState();

            // Persistence can yield across the end of the window or a recording start.
            const latestConfig = this.configuration.getConfig().analysisBackfill;
            if (
                this.stopped ||
                latestConfig?.enabled !== true ||
                isWithinAnalysisBackfillWindow(this.now(), latestConfig) === false ||
                (await this.hasActiveRecordings())
            ) {
                recordingState.attemptedNight = undefined;
                this.state!.attemptedCount = Math.max(0, this.state!.attemptedCount - 1);
                if (recordingState.subtitle === undefined && recordingState.sceneTile === undefined) {
                    delete this.state!.records[String(recordedId)];
                }
                await this.persistState();
                return false;
            }
        }
        return true;
    }

    private async findCandidate(): Promise<Candidate | null> {
        let offset = 0;
        while (this.stopped === false) {
            const [recordings] = await this.recordedDB.findAll(
                { isHalfWidth: false, isRecording: false, offset, limit: CANDIDATE_PAGE_SIZE },
                { isNeedVideoFiles: true, isNeedThumbnails: false, isNeedsDropLog: false, isNeedTags: false },
            );
            if (recordings.length === 0) return null;
            for (const recorded of recordings) {
                if (isCompletedRecording(recorded) === false) continue;
                const videoFiles = recorded.videoFiles ?? [];
                if (videoFiles.some(file => file.type === 'ts') === false) continue;
                const saved = this.state!.records[String(recorded.id)] ?? {};
                const needsSubtitle = saved.subtitle === undefined && this.hasSubtitleIndex(recorded.id) === false;
                const needsSceneTile =
                    saved.sceneTile === undefined && (await hasValidSceneTile(this.tilePath(recorded.id))) === false;
                if (needsSubtitle || needsSceneTile) return { recorded, needsSubtitle, needsSceneTile };
            }
            if (recordings.length < CANDIDATE_PAGE_SIZE) return null;
            offset += recordings.length;
        }
        return null;
    }

    private async hasActiveRecordings(): Promise<boolean> {
        const [active] = await this.recordedDB.findAll(
            { isHalfWidth: false, isRecording: true, limit: 1 },
            { isNeedVideoFiles: false, isNeedThumbnails: false, isNeedsDropLog: false, isNeedTags: false },
        );
        return active.length > 0;
    }

    private hasSubtitleIndex(recordedId: apid.RecordedId): boolean {
        return hasCaptionSource(recordedId, 'subtitle');
    }

    private createCaptionIndexJob(): CaptionIndexJob {
        return new CaptionIndexJob(this.configuration.getConfig(), this.videoFileDB, this.videoUtil, this.logger, job =>
            this.thumbnailManage.enqueueAnalysisJob(job),
        );
    }

    private tilePath(recordedId: apid.RecordedId): string {
        const config = this.configuration.getConfig();
        const root = config.thumbnailStorageRoot || config.thumbnail;
        return path.join(root, `${recordedId}.tile.webp`);
    }

    private getRecordingState(recordedId: apid.RecordedId): AnalysisBackfillRecordingState {
        if (this.state === null) throw new Error('AnalysisBackfillStateIsNotLoaded');
        const key = String(recordedId);
        return this.state.records[key] ?? {};
    }

    private resetNightIfNeeded(nightKey: string): void {
        if (this.state === null) throw new Error('AnalysisBackfillStateIsNotLoaded');
        if (this.state.nightKey === nightKey) return;
        this.state.nightKey = nightKey;
        this.state.attemptedCount = 0;
    }

    private async loadState(): Promise<void> {
        if (this.state !== null) return;
        if (this.stateLoading === null) {
            this.stateLoading = readStateFile(this.statePath)
                .then(value => {
                    if (isValidState(value)) {
                        this.state = value;
                        return;
                    }
                    this.state = { version: 1, nightKey: '', attemptedCount: 0, records: {} };
                })
                .catch(err => {
                    this.stateLoading = null;
                    throw err;
                });
        }
        await this.stateLoading;
    }

    private async persistState(): Promise<void> {
        if (this.state === null) throw new Error('AnalysisBackfillStateIsNotLoaded');
        await fs.promises.mkdir(path.dirname(this.statePath), { recursive: true });
        const temporaryPath = `${this.statePath}.tmp`;
        await fs.promises.writeFile(temporaryPath, JSON.stringify(this.state), 'utf8');
        await fs.promises.rename(temporaryPath, this.statePath);
    }
}

export const isWithinAnalysisBackfillWindow = (
    now: Date,
    config: { windowStart?: string; windowEnd?: string },
): boolean =>
    isWithinHeavyAnalysisWindow(now, {
        windowStart: config.windowStart ?? '02:00',
        windowEnd: config.windowEnd ?? '05:00',
    });

export const normalizeMaxPerNight = (value: number | undefined): number => {
    if (typeof value !== 'number' || Number.isFinite(value) === false) return DEFAULT_MAX_PER_NIGHT;
    return Math.max(1, Math.min(1000, Math.trunc(value)));
};

export const hasValidSceneTile = async (tilePath: string): Promise<boolean> => {
    try {
        const manifestPath = getSceneTileManifestPath(tilePath);
        const [manifestText, stat] = await Promise.all([
            fs.promises.readFile(manifestPath, 'utf8'),
            fs.promises.stat(tilePath),
        ]);
        const manifest = JSON.parse(manifestText) as { version?: number; frameCount?: number };
        return (
            stat.isFile() &&
            stat.size > 0 &&
            manifest.version === 1 &&
            Number.isSafeInteger(manifest.frameCount) &&
            (manifest.frameCount ?? 0) > 0
        );
    } catch (err: unknown) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT' || err instanceof SyntaxError) return false;
        throw err;
    }
};

const getNightKey = (now: Date, startValue: string, endValue: string): string => {
    const start = parseClock(startValue);
    const end = parseClock(endValue);
    const keyDate = new Date(now);
    if (start !== null && end !== null && start > end && now.getHours() * 60 + now.getMinutes() < end) {
        keyDate.setDate(keyDate.getDate() - 1);
    }
    return `${keyDate.getFullYear()}-${String(keyDate.getMonth() + 1).padStart(2, '0')}-${String(keyDate.getDate()).padStart(2, '0')}`;
};

const parseClock = (value: string): number | null => {
    const match = /^(\d{2}):(\d{2})$/.exec(value);
    if (match === null) return null;
    const hours = Number(match[1]);
    const minutes = Number(match[2]);
    return hours <= 23 && minutes <= 59 ? hours * 60 + minutes : null;
};

const isValidState = (value: unknown): value is AnalysisBackfillState => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
    const state = value as Partial<AnalysisBackfillState>;
    const isValidRecordingState = (recording: unknown): boolean => {
        if (typeof recording !== 'object' || recording === null || Array.isArray(recording)) return false;
        const item = recording as Partial<AnalysisBackfillRecordingState>;
        return (
            (item.subtitle === undefined || item.subtitle === 'completed' || item.subtitle === 'failed') &&
            (item.sceneTile === undefined || item.sceneTile === 'completed' || item.sceneTile === 'failed') &&
            (item.attemptedNight === undefined || typeof item.attemptedNight === 'string')
        );
    };
    return (
        state.version === 1 &&
        typeof state.nightKey === 'string' &&
        Number.isSafeInteger(state.attemptedCount) &&
        (state.attemptedCount ?? -1) >= 0 &&
        typeof state.records === 'object' &&
        state.records !== null &&
        Array.isArray(state.records) === false &&
        Object.values(state.records).every(isValidRecordingState)
    );
};

/** 未作成と壊れた内容は最初からやり直す。それ以外の読み取り失敗は上書きを避けるため投げる。 */
const readStateFile = async (statePath: string): Promise<unknown> => {
    try {
        return JSON.parse(await fs.promises.readFile(statePath, 'utf8'));
    } catch (err: unknown) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT' || err instanceof SyntaxError) return null;
        throw err;
    }
};

const safeErrorCode = (err: unknown): string => {
    const message = err instanceof Error ? err.message : 'UnknownError';
    return (
        message
            .split(':', 1)[0]
            .replace(/[^a-zA-Z0-9_-]/g, '')
            .slice(0, 80) || 'AnalysisBackfillFailed'
    );
};
