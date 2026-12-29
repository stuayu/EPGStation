import { spawn, type ChildProcess, type SpawnOptions } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as apid from '../../../../api';
import Recorded from '../../../db/entities/Recorded';
import IConfigFile from '../../IConfigFile';
import ILogger from '../../ILogger';
import IRecordedDB from '../../db/IRecordedDB';
import IVideoFileDB from '../../db/IVideoFileDB';
import IVideoUtil from '../../api/video/IVideoUtil';
import { withLocalRecordingReference, withLocalVideoReference } from '../../operator/storage/LocalRecordingReference';
import { getRecordedAudioMapArgs } from '../../../util/RecordedServiceUtil';
import { getSceneTileManifestPath, SceneTileManifest } from '../../operator/scene/SceneTileGenerator';
import { hasCaptionSource, replaceCaptionSource } from '../caption/CaptionIndexDB';
import OcrTileAnalyzer from './OcrTileAnalyzer';
import WhisperTranscriber from './WhisperTranscriber';
import { isCompletedRecording } from '../RecordingEligibility';

const MAX_PROBE_OUTPUT_BYTES = 64 * 1024;
const PROBE_TIMEOUT_MS = 30 * 1000;

type SpawnProcess = typeof spawn;

export default class HeavyAnalysisIndexJob {
    constructor(
        private readonly config: IConfigFile,
        private readonly recordedDB: IRecordedDB,
        private readonly videoFileDB: IVideoFileDB,
        private readonly videoUtil: IVideoUtil,
        private readonly logger: ILogger,
        private readonly whisper: WhisperTranscriber = new WhisperTranscriber(),
        private readonly ocr: OcrTileAnalyzer = new OcrTileAnalyzer(),
        private readonly dataDirectory: string = path.join(__dirname, '..', '..', '..', '..', 'data'),
    ) {}

    public transcribe(
        recordedId: apid.RecordedId,
        options: { persist?: boolean; requireEligible?: boolean } = {},
    ): Promise<number> {
        return this.withTranscriptSourceReference(recordedId, expectedVideoFileId =>
            this.transcribeInner(
                recordedId,
                options.persist !== false,
                options.requireEligible === true,
                expectedVideoFileId,
            ),
        );
    }

    public recognizeTelops(
        recordedId: apid.RecordedId,
        options: { persist?: boolean; requireEligible?: boolean } = {},
    ): Promise<number> {
        return withLocalRecordingReference(recordedId, () =>
            this.recognizeTelopsInner(recordedId, options.persist !== false, options.requireEligible === true),
        );
    }

    private async transcribeInner(
        recordedId: apid.RecordedId,
        persist: boolean,
        requireEligible: boolean,
        expectedVideoFileId: apid.VideoFileId | null,
    ): Promise<number> {
        const task = this.config.heavyAnalysis?.d1;
        if (typeof task?.command !== 'string' || Array.isArray(task.args) === false)
            return this.notEligible(requireEligible);
        const recorded = await this.recordedDB.findId(recordedId);
        if (isCompletedRecording(recorded) === false) return this.notEligible(requireEligible);
        if (hasCaptionSource(recordedId, 'subtitle')) return this.notEligible(requireEligible);

        const files = await this.videoFileDB.findRecordedId(recordedId);
        const source =
            files.find(file => file.type === 'ts' && file.isExternalFile !== true) ??
            files.find(file => file.type === 'ts');
        if (source === undefined || source.id !== expectedVideoFileId) return this.notEligible(requireEligible);
        const filePath = await this.videoUtil.getFullFilePathFromId(source.id);
        if (filePath === null) return this.notEligible(requireEligible);
        // Fail closed: D1 may run only when a local probe confirms the recording has no subtitle stream.
        if (await hasSubtitleStream(this.config.ffprobe, filePath)) {
            this.logger.system.debug(
                `skip Whisper transcription for recording with subtitles: recordedId=${recordedId}`,
            );
            return this.notEligible(requireEligible);
        }

        const cues = await this.whisper.transcribe({
            ffmpeg: this.config.ffmpeg,
            command: task.command,
            args: task.args,
            inputPath: filePath,
            workDir: path.join(this.dataDirectory, 'analysis-tmp'),
            audioMapArgs: getRecordedAudioMapArgs(recorded),
        });
        if (persist === true) {
            replaceCaptionSource(recordedId, 'transcription', cues);
            this.logger.system.info(`created local transcription index: recordedId=${recordedId}, cues=${cues.length}`);
        }
        return cues.length;
    }

    private async recognizeTelopsInner(
        recordedId: apid.RecordedId,
        persist: boolean,
        requireEligible: boolean,
    ): Promise<number> {
        const task = this.config.heavyAnalysis?.d2;
        if (typeof task?.command !== 'string' || Array.isArray(task.args) === false)
            return this.notEligible(requireEligible);
        const recorded = await this.recordedDB.findId(recordedId);
        if (isCompletedRecording(recorded) === false || isOcrGenre(recorded, task.programGenres ?? [0, 2]) === false) {
            return this.notEligible(requireEligible);
        }

        const root = this.config.thumbnailStorageRoot || this.config.thumbnail;
        const tilePath = path.join(root, `${recordedId}.tile.webp`);
        const manifestPath = getSceneTileManifestPath(tilePath);
        const [manifestText, tileStat] = await Promise.all([
            fs.promises.readFile(manifestPath, 'utf8').catch(err => {
                if (requireEligible === true && (err as NodeJS.ErrnoException).code === 'ENOENT') {
                    throw new Error('OcrBenchmarkSceneTileIsMissing');
                }
                throw err;
            }),
            fs.promises.stat(tilePath),
        ]);
        if (tileStat.isFile() === false) throw new Error('OcrSceneTileIsNotFile');
        const manifest = JSON.parse(manifestText) as SceneTileManifest;
        if (manifest.version !== 1) throw new Error('OcrSceneTileManifestUnsupported');

        const cues = await this.ocr.analyze({
            ffmpeg: this.config.ffmpeg,
            command: task.command,
            args: task.args,
            tilePath,
            manifest,
            workDirectory: path.join(this.dataDirectory, 'analysis-tmp'),
        });
        if (persist === true) {
            replaceCaptionSource(recordedId, 'ocr', cues);
            this.logger.system.info(`created local OCR index: recordedId=${recordedId}, cues=${cues.length}`);
        }
        return cues.length;
    }

    private notEligible(requireEligible: boolean): number {
        if (requireEligible === true) throw new Error('HeavyAnalysisBenchmarkRecordingNotEligible');
        return 0;
    }

    private async withTranscriptSourceReference<T>(
        recordedId: apid.RecordedId,
        operation: (expectedVideoFileId: apid.VideoFileId | null) => Promise<T>,
    ): Promise<T> {
        const files = await this.videoFileDB.findRecordedId(recordedId);
        const source =
            files.find(file => file.type === 'ts' && file.isExternalFile !== true) ??
            files.find(file => file.type === 'ts');
        if (source === undefined) return operation(null);
        return withLocalVideoReference(this.videoFileDB, source.id, () => operation(source.id));
    }
}

export const hasSubtitleStream = (
    ffprobe: string,
    inputPath: string,
    spawnProcess: SpawnProcess = spawn,
    timeoutMs: number = PROBE_TIMEOUT_MS,
): Promise<boolean> =>
    new Promise((resolve, reject) => {
        let child: ChildProcess;
        try {
            const options: SpawnOptions = {
                shell: false,
                windowsHide: true,
                stdio: ['ignore', 'pipe', 'pipe'],
            };
            child = spawnProcess(
                ffprobe,
                [
                    '-hide_banner',
                    '-v',
                    'error',
                    '-select_streams',
                    's',
                    '-show_entries',
                    'stream=index',
                    '-of',
                    'csv=p=0',
                    inputPath,
                ],
                options,
            );
        } catch (err: unknown) {
            reject(err);
            return;
        }

        let stdout = '';
        let stderr = '';
        let timedOut = false;
        let outputTooLarge = false;
        let settled = false;
        let processError = false;
        const timer = setTimeout(() => {
            timedOut = true;
            try {
                child.kill('SIGKILL');
            } catch (_err: unknown) {
                // Keep waiting for close so an unresponsive probe cannot overlap later analysis.
            }
        }, timeoutMs);
        const finish = (error?: Error): void => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            if (error !== undefined) reject(error);
            else resolve(stdout.trim().length > 0);
        };
        child.stdout?.on('data', chunk => {
            stdout += String(chunk);
            if (Buffer.byteLength(stdout, 'utf8') > MAX_PROBE_OUTPUT_BYTES && outputTooLarge === false) {
                outputTooLarge = true;
                try {
                    child.kill('SIGKILL');
                } catch (_err: unknown) {
                    // Keep the analysis queue held until close even if the OS rejects the signal.
                }
            }
        });
        child.stderr?.on('data', chunk => {
            stderr = `${stderr}${String(chunk)}`.slice(-MAX_PROBE_OUTPUT_BYTES);
        });
        child.once('error', err => {
            if (child.pid !== undefined) {
                processError = true;
                return;
            }
            finish(new Error(`SubtitleProbeSpawn:${err.message}`));
        });
        child.once('close', (code, signal) => {
            if (timedOut) {
                finish(new Error('SubtitleProbeTimeout'));
                return;
            }
            if (outputTooLarge) {
                finish(new Error('SubtitleProbeOutputTooLarge'));
                return;
            }
            if (processError) {
                finish(new Error('SubtitleProbeProcessError'));
                return;
            }
            if (code !== 0) {
                finish(new Error(`SubtitleProbeExit:${String(code)}:${String(signal)}:${stderr}`));
                return;
            }
            finish();
        });
    });

export const isOcrGenre = (recorded: Pick<Recorded, 'genre1' | 'genre2' | 'genre3'>, configured: number[]): boolean => {
    const permitted = new Set(configured.filter(value => Number.isSafeInteger(value) && value >= 0 && value <= 15));
    return [recorded.genre1, recorded.genre2, recorded.genre3].some(
        genre => typeof genre === 'number' && permitted.has(genre),
    );
};
