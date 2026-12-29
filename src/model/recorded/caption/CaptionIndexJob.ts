import { spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as apid from '../../../../api';
import Recorded from '../../../db/entities/Recorded';
import IConfigFile from '../../IConfigFile';
import ILogger from '../../ILogger';
import IVideoFileDB from '../../db/IVideoFileDB';
import IVideoUtil from '../../api/video/IVideoUtil';
import { parseAssCaptionCues } from './CaptionTextUtil';
import { deleteCaptionCues, replaceCaptionCues } from './CaptionIndexDB';
import { isCompletedRecording } from '../RecordingEligibility';
import { withLocalVideoReference } from '../../operator/storage/LocalRecordingReference';

/** Operator-only caption writer. Work is serialized so caption extraction does not compete with itself. */
export default class CaptionIndexJob {
    private queue: Promise<void> = Promise.resolve();

    constructor(
        private readonly config: IConfigFile,
        private readonly videoFileDB: IVideoFileDB,
        private readonly videoUtil: IVideoUtil,
        private readonly logger: ILogger,
        private readonly schedule?: <T>(job: () => Promise<T>) => Promise<T>,
    ) {}

    public enqueue(recordedId: apid.RecordedId): void {
        void this.enqueueAndWait(recordedId).catch(err => {
            this.logger.system.error(`caption indexing failed for recordedId=${recordedId}: ${String(err)}`);
        });
    }

    /** Queue indexing and resolve only after it runs; `false` means the optional start guard closed. */
    public enqueueAndWait(
        recordedId: apid.RecordedId,
        shouldStart?: () => Promise<boolean> | boolean,
    ): Promise<boolean> {
        const job = async (): Promise<boolean> => {
            if (shouldStart !== undefined && (await shouldStart()) === false) return false;
            await this.index(recordedId);
            return true;
        };
        if (this.schedule !== undefined) return this.schedule(job);
        const queued = this.queue.then(job);
        this.queue = queued.then(
            () => {},
            () => {},
        );
        return queued;
    }

    public remove(recordedId: apid.RecordedId): void {
        const job = async (): Promise<void> => {
            try {
                await deleteCaptionCues(recordedId);
            } catch (err) {
                this.logger.system.error(`caption index deletion failed for recordedId=${recordedId}: ${String(err)}`);
            }
        };
        if (this.schedule !== undefined) {
            void this.schedule(job);
            return;
        }
        this.queue = this.queue.then(job);
    }

    private async index(recordedId: apid.RecordedId): Promise<void> {
        const files = await this.videoFileDB.findRecordedId(recordedId);
        const source =
            files.find(file => file.type === 'ts' && file.isExternalFile !== true) ??
            files.find(file => file.type === 'ts');
        if (source === undefined) throw new Error('CaptionIndexTsSourceIsMissing');
        await withLocalVideoReference(this.videoFileDB, source.id, async () => {
            const filePath = await this.videoUtil.getFullFilePathFromId(source.id);
            if (filePath === null) throw new Error('CaptionIndexTsSourcePathIsMissing');

            const sidecarPath = `${filePath.slice(0, filePath.length - path.extname(filePath).length)}.ass`;
            let ass: string;
            if (fs.existsSync(sidecarPath)) {
                ass = await fs.promises.readFile(sidecarPath, 'utf8');
            } else {
                ass = await this.extractAss(filePath);
            }
            replaceCaptionCues(recordedId, parseAssCaptionCues(ass));
        });
    }

    private extractAss(filePath: string): Promise<string> {
        return new Promise((resolve, reject) => {
            const child = spawn(
                this.config.ffmpeg,
                [
                    '-hide_banner',
                    '-loglevel',
                    'error',
                    '-i',
                    filePath,
                    '-map',
                    '0:s:0?',
                    '-c:s',
                    'ass',
                    '-f',
                    'ass',
                    'pipe:1',
                ],
                { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
            );
            const stdout: Buffer[] = [];
            const stderr: Buffer[] = [];
            let size = 0;
            const timeout = setTimeout(
                () => {
                    child.kill();
                    reject(new Error('CaptionFfmpegTimeout'));
                },
                60 * 60 * 1000,
            );
            child.stdout.on('data', chunk => {
                size += chunk.length;
                if (size > 64 * 1024 * 1024) {
                    child.kill();
                    reject(new Error('CaptionOutputTooLarge'));
                    return;
                }
                stdout.push(Buffer.from(chunk));
            });
            child.stderr.on('data', chunk => stderr.push(Buffer.from(chunk).subarray(-8192)));
            child.once('error', err => {
                clearTimeout(timeout);
                reject(err);
            });
            child.once('close', code => {
                clearTimeout(timeout);
                if (code === 0) resolve(Buffer.concat(stdout).toString('utf8'));
                else
                    reject(
                        new Error(`CaptionFfmpegExit:${code}:${Buffer.concat(stderr).toString('utf8').slice(-2000)}`),
                    );
            });
        });
    }
}

export const isCaptionIndexableRecording = (recorded: Pick<Recorded, 'isRecording' | 'recordingStatus'>): boolean =>
    isCompletedRecording(recorded);
