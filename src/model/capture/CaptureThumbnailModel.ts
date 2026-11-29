import { execFile } from 'child_process';
import fs from 'fs';
import { randomBytes } from 'crypto';
import { inject, injectable } from 'inversify';
import ILogger from '../ILogger';
import ILoggerModel from '../ILoggerModel';
import IConfiguration from '../IConfiguration';
import ICaptureStorage from './ICaptureStorage';
import ICaptureThumbnailModel, { CaptureThumbnailTarget } from './ICaptureThumbnailModel';

@injectable()
export default class CaptureThumbnailModel implements ICaptureThumbnailModel {
    // 一覧用の幅。高さは縦横比を保つ
    private static readonly THUMBNAIL_WIDTH = 480;
    // 1 枚あたりの生成上限 (壊れた画像で ffmpeg が固まっても一覧全体を止めない)
    private static readonly TIMEOUT_MS = 30 * 1000;
    // 同時に動かす ffmpeg の数 (一覧は 1 画面で数十枚を同時に要求するため、絞らないとプロセスが溢れる)
    private static readonly MAX_CONCURRENT = 2;

    private readonly log: ILogger;
    // 生成中のものを sha256 ごとに共有する (同じ画像を同時に要求されても 1 回だけ生成する)
    private readonly inFlight = new Map<string, Promise<void>>();
    private running: number = 0;
    private readonly waiting: Array<() => void> = [];

    constructor(
        @inject('ILoggerModel') logger: ILoggerModel,
        @inject('IConfiguration') private readonly configuration: IConfiguration,
        @inject('ICaptureStorage') private readonly storage: ICaptureStorage,
    ) {
        this.log = logger.getLogger();
    }

    public async getThumbnail(capture: {
        sha256: string;
        filePath: string;
        mimeType: string;
    }): Promise<CaptureThumbnailTarget> {
        const original = this.storage.resolveFilePath(capture.filePath);
        if (original === null) throw new Error('CaptureFileIsNull');

        const cachePath = await this.storage.getThumbnailCachePath(capture.sha256);
        if (await this.exists(cachePath)) return { filePath: cachePath, mimeType: 'image/jpeg' };

        try {
            await this.generateOnce(capture.sha256, original, cachePath);

            return { filePath: cachePath, mimeType: 'image/jpeg' };
        } catch (err) {
            this.log.system.warn(`capture thumbnail generation failed: ${capture.sha256}`);
            this.log.system.warn(err);

            return { filePath: original, mimeType: capture.mimeType === 'image/png' ? 'image/png' : 'image/jpeg' };
        }
    }

    /**
     * 同じ画像の生成を 1 本にまとめ、同時実行数を制限して ffmpeg で作る
     * @param sha256: string
     * @param input: string
     * @param output: string
     * @return Promise<void>
     */
    private generateOnce(sha256: string, input: string, output: string): Promise<void> {
        const existing = this.inFlight.get(sha256);
        if (existing !== undefined) return existing;
        const task = this.acquire()
            .then(() => this.generate(input, output))
            .finally(() => {
                this.release();
                this.inFlight.delete(sha256);
            });
        this.inFlight.set(sha256, task);

        return task;
    }

    private acquire(): Promise<void> {
        if (this.running < CaptureThumbnailModel.MAX_CONCURRENT) {
            this.running++;
            return Promise.resolve();
        }

        return new Promise<void>(resolve => {
            this.waiting.push(() => {
                this.running++;
                resolve();
            });
        });
    }

    private release(): void {
        this.running--;
        const next = this.waiting.shift();
        if (next !== undefined) next();
    }

    /**
     * ffmpeg で縮小画像を作る。シェルを介さず引数配列で渡し、一時ファイルから改名して出力する
     * @param input: string 入力画像の絶対パス
     * @param output: string キャッシュの絶対パス
     * @return Promise<void>
     */
    private async generate(input: string, output: string): Promise<void> {
        const ffmpeg = this.configuration.getConfig().ffmpeg;
        const tempOutput = `${output}.${randomBytes(6).toString('hex')}.tmp.jpg`;
        const args = [
            '-nostdin',
            '-hide_banner',
            '-loglevel',
            'error',
            '-y',
            '-i',
            input,
            '-vf',
            `scale=${CaptureThumbnailModel.THUMBNAIL_WIDTH}:-2`,
            '-frames:v',
            '1',
            '-f',
            'image2',
            tempOutput,
        ];
        try {
            await new Promise<void>((resolve, reject) => {
                execFile(
                    ffmpeg,
                    args,
                    { timeout: CaptureThumbnailModel.TIMEOUT_MS, windowsHide: true },
                    (err, _stdout, stderr) => {
                        if (err) {
                            reject(new Error(`ffmpeg failed: ${stderr || err.message}`));
                            return;
                        }
                        resolve();
                    },
                );
            });
            await fs.promises.rename(tempOutput, output);
        } finally {
            await fs.promises.rm(tempOutput, { force: true }).catch(() => undefined);
        }
    }

    private async exists(filePath: string): Promise<boolean> {
        try {
            await fs.promises.access(filePath);

            return true;
        } catch {
            return false;
        }
    }
}
