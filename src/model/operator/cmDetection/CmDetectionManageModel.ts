import { spawn } from 'child_process';
import * as fs from 'fs';
import { inject, injectable } from 'inversify';
import * as apid from '../../../../api';
import ChapterFileUtil from '../../../util/ChapterFileUtil';
import CmDetectionFileUtil from '../../../util/CmDetectionFileUtil';
import IChannelDB from '../../db/IChannelDB';
import IRecordedDB from '../../db/IRecordedDB';
import IVideoFileDB from '../../db/IVideoFileDB';
import AmatsukazeCmDetector from '../../cmDetection/AmatsukazeCmDetector';
import { resolveCmDetectionConfig } from '../../cmDetection/CmDetectionConfig';
import IConfiguration from '../../IConfiguration';
import ILogger from '../../ILogger';
import ILoggerModel from '../../ILoggerModel';
import { IPromiseQueue } from '../../IPromiseQueue';
import IVideoUtil from '../../api/video/IVideoUtil';
import {
    CmInterval,
    CM_DETECT_PARAMETERS,
    createChapterText,
    detectCmIntervals,
    parseSilenceDetectOutput,
} from '../../../util/CmDetectUtil';
import { computeVideoStartOffset, shiftCommercials } from '../../../util/AmatsukazeCmUtil';
import ICmDetectionManageModel from './ICmDetectionManageModel';
import { withLocalVideoReference } from '../storage/LocalRecordingReference';
import { getRecordedAudioMapArgs, getRecordedServiceId } from '../../../util/RecordedServiceUtil';

@injectable()
export default class CmDetectionManageModel implements ICmDetectionManageModel {
    private static readonly TIMEOUT_MS = 60 * 60 * 1000;
    private log: ILogger;
    private config: IConfiguration;
    private queue: IPromiseQueue;
    private videoDB: IVideoFileDB;
    private videoUtil: IVideoUtil;
    private recordedDB?: IRecordedDB;
    private channelDB?: IChannelDB;
    private amatsukazeDetector = this.createDetector();
    private queued = new Set<apid.VideoFileId>();

    constructor(
        @inject('ILoggerModel') logger: ILoggerModel,
        @inject('IConfiguration') config: IConfiguration,
        @inject('IPromiseQueue') queue: IPromiseQueue,
        @inject('IVideoFileDB') videoDB: IVideoFileDB,
        @inject('IVideoUtil') videoUtil: IVideoUtil,
        @inject('IRecordedDB') recordedDB?: IRecordedDB,
        @inject('IChannelDB') channelDB?: IChannelDB,
    ) {
        this.log = logger.getLogger();
        this.config = config;
        this.queue = queue;
        this.videoDB = videoDB;
        this.videoUtil = videoUtil;
        this.recordedDB = recordedDB;
        this.channelDB = channelDB;
    }

    public addImported(videoFileId: apid.VideoFileId): void {
        if (resolveCmDetectionConfig(this.config.getConfig()).runOnImport !== true) return;
        this.add(videoFileId);
    }

    public add(videoFileId: apid.VideoFileId): void {
        if (this.config.getConfig().cmDetection?.enabled !== true || this.queued.has(videoFileId)) return;
        this.queued.add(videoFileId);
        this.queue.add<void>(() =>
            this.detect(videoFileId)
                .catch(err => {
                    this.log.system.warn(`CM chapter detection failed: videoFileId=${videoFileId}`);
                    this.log.system.warn(err);
                })
                .finally(() => this.queued.delete(videoFileId)),
        );
    }

    private async detect(videoFileId: apid.VideoFileId): Promise<void> {
        await withLocalVideoReference(this.videoDB, videoFileId, () => this.detectInner(videoFileId));
    }

    private async detectInner(videoFileId: apid.VideoFileId): Promise<void> {
        const settings = resolveCmDetectionConfig(this.config.getConfig());
        if (settings.enabled !== true) return;
        const video = await this.videoDB.findId(videoFileId);
        if (video === null || video.type !== 'ts') return;
        const filePath = await this.videoUtil.getFullFilePathFromId(videoFileId);
        if (filePath === null) return;
        const chapterPath = ChapterFileUtil.getChapterFilePath(filePath);
        const evidencePath = CmDetectionFileUtil.getEvidencePath(filePath);
        const recorded = this.recordedDB === undefined ? null : await this.recordedDB.findId(video.recordedId);
        const serviceMapArgs = video.type === 'ts' && recorded !== null ? getRecordedAudioMapArgs(recorded) : [];

        // 検出の方式が変わったとき (silence → amatsukaze など) は、EPGStation が作った前回の結果を作り直す。
        // 利用者や Amatsukaze が置いたチャプターファイル (証拠 JSON が無いもの) には触れない
        let previousEngine: string | null = null;
        if (fs.existsSync(evidencePath)) {
            try {
                const previous = JSON.parse(await fs.promises.readFile(evidencePath, 'utf8'));
                if (previous.videoFileName === filePath.split(/[\\/]/).pop() && previous.chapterWritten === true) {
                    previousEngine = typeof previous.engine === 'string' ? previous.engine : 'silence';
                }
            } catch {
                // 不正/古い判定JSONは再検出可能にする
            }
        }
        if (previousEngine !== null && previousEngine === settings.engine) return;
        if (fs.existsSync(chapterPath) && previousEngine === null) return;
        const ffmpeg = this.config.getConfig().ffmpeg;
        const embeddedResult = await this.run(this.config.getConfig().ffprobe, [
            '-v',
            '0',
            '-show_chapters',
            '-of',
            'json',
            filePath,
        ]);
        if (JSON.parse(embeddedResult.output).chapters?.length > 0) return;

        let duration: number;
        let commercials: CmInterval[];
        let evidenceBody: Record<string, unknown>;
        let chapterWritten: boolean;
        const amatsukaze =
            settings.engine === 'amatsukaze' ? await this.detectWithAmatsukaze(videoFileId, filePath, settings) : null;
        if (amatsukaze !== null) {
            // Amatsukaze のフレーム番号は映像の先頭が 0。動画の時間軸 (音声が先に始まる分を含む) へそろえる
            const probed = await this.probeTiming(filePath);
            duration = probed.duration ?? amatsukaze.duration + probed.offset;
            commercials = shiftCommercials(amatsukaze.commercials, probed.offset, duration);
            chapterWritten = commercials.length > 0;
            evidenceBody = {
                version: 2,
                engine: 'amatsukaze',
                videoFileName: filePath.split(/[\\/]/).pop(),
                chapterWritten,
                duration,
                jlsCommand: settings.amatsukaze.jlsCommand,
                logos: amatsukaze.logos,
                logoGenerated: amatsukaze.logoGenerated,
                fps: amatsukaze.fps,
                elapsedMs: amatsukaze.elapsedMs,
                videoStartOffset: probed.offset,
                trim: amatsukaze.trim,
                segments: amatsukaze.segments,
                commercials,
            };
        } else {
            const detection = await this.run(ffmpeg, [
                '-hide_banner',
                '-nostats',
                '-i',
                filePath,
                ...(serviceMapArgs.length > 0 ? serviceMapArgs : ['-map', '0:a:0']),
                '-vn',
                '-af',
                `silencedetect=noise=${CM_DETECT_PARAMETERS.silenceNoiseDb}dB:d=${CM_DETECT_PARAMETERS.minSilenceSeconds}`,
                '-f',
                'null',
                '-',
            ]);
            const durationMatch = detection.output.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
            if (durationMatch === null) throw new Error('DurationNotFound');
            duration = Number(durationMatch[1]) * 3600 + Number(durationMatch[2]) * 60 + Number(durationMatch[3]);
            const silences = parseSilenceDetectOutput(detection.output);
            commercials = detectCmIntervals(duration, silences);
            chapterWritten = silences.length > 0 || commercials.length > 0;
            evidenceBody = {
                version: 1,
                engine: 'silence',
                videoFileName: filePath.split(/[\\/]/).pop(),
                chapterWritten,
                duration,
                parameters: CM_DETECT_PARAMETERS,
                silences,
                commercials,
            };
        }
        const evidence = JSON.stringify(evidenceBody, null, 2);
        const text = chapterWritten ? createChapterText(duration, commercials) : null;
        const suffix = `.tmp-${process.pid}-${Date.now()}`;
        const evidenceTempPath = `${evidencePath}${suffix}`;
        const chapterTempPath = `${chapterPath}${suffix}`;
        let chapterCommitted = false;
        try {
            await fs.promises.writeFile(evidenceTempPath, evidence, 'utf8');
            if (text !== null) {
                await fs.promises.writeFile(chapterTempPath, text, 'utf8');
                await fs.promises.rename(chapterTempPath, chapterPath);
                chapterCommitted = true;
            }
            await fs.promises.rename(evidenceTempPath, evidencePath);
        } catch (err) {
            await fs.promises.unlink(evidenceTempPath).catch(() => {});
            await fs.promises.unlink(chapterTempPath).catch(() => {});
            if (chapterCommitted) await fs.promises.unlink(chapterPath).catch(() => {});
            this.log.system.warn(`cannot write CM chapters: ${chapterPath}`);
            this.log.system.warn(err);
        }
    }

    /**
     * Amatsukaze の CM 解析で検出する。解析できなかったときは、設定 (fallbackToSilence) に従って
     * null (= 無音だけの方式で続ける) を返すか、エラーにする。
     */
    private createDetector(): AmatsukazeCmDetector {
        const detector = new AmatsukazeCmDetector();
        detector.onLogoGenerationFailed = err => {
            this.log.system.warn('CM detection: could not generate a logo, continue without a logo');
            this.log.system.warn(err);
        };

        return detector;
    }

    private async detectWithAmatsukaze(
        videoFileId: apid.VideoFileId,
        filePath: string,
        settings: ReturnType<typeof resolveCmDetectionConfig>,
    ): Promise<Awaited<ReturnType<AmatsukazeCmDetector['detect']>> | null> {
        try {
            const serviceId = await this.resolveServiceId(videoFileId);
            const result = await this.amatsukazeDetector.detect({
                videoPath: filePath,
                serviceId,
                settings: settings.amatsukaze,
            });
            const seconds = Math.round(result.elapsedMs / 1000);
            this.log.system.info(
                `CM detection (Amatsukaze): videoFileId=${videoFileId} commercials=${result.commercials.length} ${seconds}s logos=${result.logos.length}`,
            );

            return result;
        } catch (err) {
            if (settings.amatsukaze.fallbackToSilence !== true) throw err;
            this.log.system.warn(`CM detection (Amatsukaze) failed, fall back to silence: videoFileId=${videoFileId}`);
            this.log.system.warn(err);

            return null;
        }
    }

    /**
     * 動画の長さと、映像の先頭が動画の時間軸の何秒目かを ffprobe で調べる。調べられなければ、ずれなし・長さ不明にする
     */
    private async probeTiming(filePath: string): Promise<{ offset: number; duration: number | null }> {
        try {
            const result = await this.run(this.config.getConfig().ffprobe, [
                '-v',
                '0',
                '-show_entries',
                'format=duration:stream=codec_type,start_time',
                '-of',
                'json',
                filePath,
            ]);
            const json = JSON.parse(result.output);
            const duration = Number(json.format?.duration);

            return {
                offset: computeVideoStartOffset(Array.isArray(json.streams) ? json.streams : []),
                duration: Number.isFinite(duration) && duration > 0 ? duration : null,
            };
        } catch (err) {
            this.log.system.warn('CM detection: could not probe stream timing, use frame times as they are');
            this.log.system.warn(err);

            return { offset: 0, duration: null };
        }
    }

    /**
     * 動画の放送局のサービス ID を求める (ロゴの選択と、解析する TS 内のサービスの指定に使う)。分からなければ null
     */
    private async resolveServiceId(videoFileId: apid.VideoFileId): Promise<number | null> {
        if (typeof this.recordedDB === 'undefined' || typeof this.channelDB === 'undefined') return null;
        const video = await this.videoDB.findId(videoFileId);
        if (video === null) return null;
        const recorded = await this.recordedDB.findId(video.recordedId);
        if (recorded === null || typeof recorded.channelId !== 'number') return null;
        if (recorded.recordAllServices === true) {
            const storedServiceId = getRecordedServiceId(recorded);
            if (storedServiceId !== null) return storedServiceId;
        }
        const channel = await this.channelDB.findId(recorded.channelId);

        return channel === null ? null : channel.serviceId;
    }

    private run(command: string, args: string[]): Promise<{ output: string; code: number }> {
        return new Promise((resolve, reject) => {
            const child = spawn(command, args, { windowsHide: true });
            let stderr = '';
            let stdout = '';
            child.stdout?.on('data', data => {
                stdout += data.toString();
            });
            let failure: Error | undefined;
            const timer = setTimeout(() => {
                failure = new Error('CmDetectionTimeout');
                child.kill('SIGKILL');
            }, CmDetectionManageModel.TIMEOUT_MS);
            child.stderr?.on('data', data => {
                stderr += data.toString();
            });
            child.on('error', err => {
                failure ??= err;
            });
            child.on('close', code => {
                clearTimeout(timer);
                if (failure !== undefined) reject(failure);
                else if (code === 0) resolve({ output: stdout.length > 0 ? stdout : stderr, code });
                else reject(new Error(`process exited ${code}: ${stderr.slice(-1000)}`));
            });
        });
    }
}
