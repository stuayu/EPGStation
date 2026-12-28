import { EncodePreflightRejected } from './NoEncodeSlotBeforeSpawn';
import { ChildProcess } from 'child_process';
import * as events from 'events';
import { inject, injectable, optional } from 'inversify';
import * as path from 'path';
import * as apid from '../../../../api';
import FileUtil from '../../../util/FileUtil';
import ProcessUtil from '../../../util/ProcessUtil';
import IVideoUtil from '../../api/video/IVideoUtil';
import { acquireRecordingReference, RecordingReferenceScope } from '../RecordingReferenceScope';
import * as fs from 'node:fs';
import IChannelDB from '../../db/IChannelDB';
import IRecordedDB from '../../db/IRecordedDB';
import IVideoFileDB from '../../db/IVideoFileDB';
import IEncodeEvent from '../../event/IEncodeEvent';
import IConfiguration from '../../IConfiguration';
import IConfigFile from '../../IConfigFile';
import IHardwareEncoderDetector from '../../encoder/IHardwareEncoderDetector';
import { getEncodeHardwarePreset } from '../../encoder/HardwareEncoderDetector';
import { getRecordedServiceId } from '../../../util/RecordedServiceUtil';
import ILogger from '../../ILogger';
import ILoggerModel from '../../ILoggerModel';
import IEncodeFileManageModel from './IEncodeFileManageModel';
import IEncodeProcessManageModel from './IEncodeProcessManageModel';
import { EncodeOption, EncodeProgressInfo, IEncoderModel } from './IEncoderModel';
import IRecordingUtilModel from '../../operator/recording/IRecordingUtilModel';

@injectable()
class EncoderModel implements IEncoderModel {
    private log: ILogger;
    private configure: IConfiguration;
    private processManager: IEncodeProcessManageModel;
    private fileManager: IEncodeFileManageModel;
    private videoFileDB: IVideoFileDB;
    private recordedDB: IRecordedDB;
    private channelDB: IChannelDB;
    private videoUtil: IVideoUtil;
    private encodeEvent: IEncodeEvent;
    private recodingUtil: IRecordingUtilModel;

    private listener: events.EventEmitter = new events.EventEmitter();

    private encodeOption: EncodeOption | null = null; // エンコード情報
    private childProcess: ChildProcess | null = null; // エンコードプロセス
    private timerId: ReturnType<typeof setTimeout> | null = null; // タイムアウト検知用タイマーid
    private isCanceld: boolean = false; // キャンセルが呼び出されたか?
    private progressInfo: EncodeProgressInfo | null = null;
    private stderrLogs: string[] = []; // 失敗時に出し直すための標準エラー出力 (直近のみ保持)
    // 標準出力は 1 回の data イベントで JSON 1 行が揃うとは限らない
    private stdoutBuffer: string = '';
    // エンコードプロセスが申告してきた実際の出力先 (出力先を自分で決めるコマンド用)
    private reportedOutputFilePath: string | null = null;
    private stillAdmitted?: () => boolean;
    private referenceScope: RecordingReferenceScope | null = null;

    constructor(
        @inject('ILoggerModel') logger: ILoggerModel,
        @inject('IConfiguration') configure: IConfiguration,
        @inject('IEncodeProcessManageModel') processManager: IEncodeProcessManageModel,
        @inject('IEncodeFileManageModel') fileManager: IEncodeFileManageModel,
        @inject('IVideoFileDB') videoFileDB: IVideoFileDB,
        @inject('IRecordedDB') recordedDB: IRecordedDB,
        @inject('IChannelDB') channelDB: IChannelDB,
        @inject('IVideoUtil') videoUtil: IVideoUtil,
        @inject('IEncodeEvent') encodeEvent: IEncodeEvent,
        @inject('IRecordingUtilModel') recodingUtil: IRecordingUtilModel,
        @inject('IHardwareEncoderDetector')
        @optional()
        private readonly hardwareEncoderDetector?: IHardwareEncoderDetector,
    ) {
        this.log = logger.getLogger();
        this.configure = configure;
        this.processManager = processManager;
        this.fileManager = fileManager;
        this.videoFileDB = videoFileDB;
        this.recordedDB = recordedDB;
        this.channelDB = channelDB;
        this.videoUtil = videoUtil;
        this.encodeEvent = encodeEvent;
        this.recodingUtil = recodingUtil;
    }

    /**
     * エンコードに必要な設定をセットする
     * @param encodeOption: EncodeOption
     */
    public setOption(encodeOption: EncodeOption): void {
        if (this.encodeOption !== null) {
            this.log.encode.error('encodeOption is not null');
            throw new Error('EncodeSetOptionError');
        }

        this.encodeOption = encodeOption;
    }

    /**
     * エンコード終了イベント登録
     * @param callback
     */
    public setOnFinish(
        callback: (isError: boolean, outputFilePath: string | null, releaseReference?: () => Promise<void>) => void,
    ): void {
        this.listener.once(EncoderModel.ENCODE_FINISH_EVENT, callback);
    }

    /**
     * エンコード開始
     */
    public async start(admitAtSpawn?: () => boolean): Promise<void> {
        if (this.referenceScope !== null) throw new Error('RecordingReferenceAlreadyAcquired');
        this.stillAdmitted = admitAtSpawn;
        let constructing = false;
        try {
            this.referenceScope = new RecordingReferenceScope(
                await acquireRecordingReference(this.encodeOption?.sourceVideoFileId),
            );
            await this.startInner(() => {
                if (admitAtSpawn && !admitAtSpawn()) throw new Error('EncodeAdmissionClosed');
                constructing = true;
            });
        } catch (err) {
            const scope = this.referenceScope;
            this.referenceScope = null;
            if (scope !== null) void scope.finish().catch(releaseErr => this.log.encode.error(releaseErr));
            throw constructing ? err : new EncodePreflightRejected(err);
        }
    }

    private async startInner(beforeProcess: () => void): Promise<void> {
        if (this.encodeOption === null) {
            this.log.encode.error('encodeOption is null');
            throw new Error('EncodeOptionIsNull');
        }

        // エンコード元ファイルの情報を取得
        const video = await this.videoFileDB.findId(this.encodeOption.sourceVideoFileId);
        if (video === null) {
            throw new Error('VideoFileIdIsNotFound');
        }

        // 番組情報を取得する
        const recorded = await this.recordedDB.findId(this.encodeOption.recordedId);
        if (recorded === null) {
            throw new Error('RecordedIsNotFound');
        }
        const recordedServiceId =
            video.type === 'ts' && recorded.recordAllServices === true ? getRecordedServiceId(recorded) : null;
        if (video.type === 'ts' && recorded.recordAllServices === true && recordedServiceId === null) {
            throw new Error('RecordedMainServiceIdIsNotFound');
        }

        // 放送局情報を取得する
        const channel = await this.channelDB.findId(recorded.channelId);
        if (channel === null) {
            throw new Error('ChannelIsNotFound');
        }

        // ソースビデオファイルのファイルパスを生成する
        const inputFilePath = await this.videoUtil.getFullFilePathFromId(this.encodeOption.sourceVideoFileId);
        if (inputFilePath === null) {
            throw new Error('VideoPathIsNotFound');
        }

        // ソースビデオファイルの存在を確認
        try {
            await FileUtil.stat(inputFilePath);
        } catch (err: any) {
            this.log.encode.error(`video file is not found: ${inputFilePath}`);
            throw err;
        }

        // エンコードコマンド設定を探す (id 優先、見つからなければ name にフォールバック)
        const encodeCmd = this.findEncodeCmd(this.encodeOption.mode);
        if (typeof encodeCmd === 'undefined') {
            throw new Error('EncodeCommandIsNotFound');
        }

        // 出力先ディレクトリパスを取得する
        const outputDirPath = typeof encodeCmd.suffix === 'undefined' ? null : await this.getDirPath(this.encodeOption);

        // 出力先ディレクトリの存在確認 & 作成
        if (outputDirPath !== null) {
            try {
                await FileUtil.stat(outputDirPath);
            } catch (e: any) {
                // ディレクトリが存在しなければ作成する
                this.log.encode.info(`mkdirp: ${outputDirPath}`);
                await FileUtil.mkdir(outputDirPath);
            }
        }

        // 出力先をファイルパスを生成する
        const outputFilePath =
            outputDirPath === null || typeof encodeCmd.suffix === 'undefined'
                ? null
                : await this.fileManager.getFilePath(outputDirPath, inputFilePath, encodeCmd.suffix);

        const config = this.configure.getConfig();

        // DIR
        let dir: string = '';
        if (typeof encodeCmd.suffix === 'undefined' && typeof this.encodeOption.directory !== 'undefined') {
            dir = this.encodeOption.directory;
        } else if (outputFilePath !== null) {
            dir = outputFilePath;
        }

        // エンコード開始
        this.log.encode.info(
            `encode start. mode: ${this.encodeOption.mode} name: ${recorded.name} file: ${inputFilePath} -> ${outputFilePath}`,
        );
        this.log.encode.info(`encodeId: ${this.encodeOption.encodeId}`);
        this.log.encode.info(`encodeCmd.suffix: ${encodeCmd.suffix}`);
        this.log.encode.info(`queueItem.directory: ${this.encodeOption.directory}`);
        this.log.encode.info(`outputFilePath: ${outputFilePath}`);

        // プロセス生成直前にstdout状態を初期化し、生成失敗時に出力名予約を返す。
        this.stderrLogs = [];
        this.stdoutBuffer = '';
        this.reportedOutputFilePath = null;
        this.childProcess = null;
        try {
            beforeProcess();
            this.childProcess = await this.processManager.create({
                input: inputFilePath,
                output: outputFilePath,
                cmd: encodeCmd.cmd,
                priority: EncoderModel.ENCODE_PRIPORITY,
                spawnOption: {
                    env: {
                        ...process.env,
                        RECORDEDID: recorded.id.toString(10),
                        INPUT: inputFilePath,
                        OUTPUT: outputFilePath === null ? '' : outputFilePath,
                        DIR: dir,
                        SUBDIR: this.encodeOption.directory || '',
                        FFMPEG: config.ffmpeg,
                        FFPROBE: config.ffprobe,
                        // rigaya 系エンコーダ (config/enc.js の qsvencc_*/nvencc_*/vceencc_* プリセットが参照する)
                        QSVENCC: config.qsvencc || '',
                        NVENCC: config.nvencc || '',
                        VCEENCC: config.vceencc || '',
                        HWENCODER_H264: this.hardwareEncoderDetector
                            ? getEncodeHardwarePreset(this.hardwareEncoderDetector.getStreamEncoder('h264'), 'h264')
                            : '',
                        HWENCODER_HEVC: this.hardwareEncoderDetector
                            ? getEncodeHardwarePreset(this.hardwareEncoderDetector.getStreamEncoder('hevc'), 'hevc')
                            : '',
                        NAME: recorded.name,
                        HALF_WIDTH_NAME: recorded.halfWidthName,
                        DESCRIPTION: recorded.description || '',
                        HALF_WIDTH_DESCRIPTION: recorded.halfWidthDescription || '',
                        EXTENDED: recorded.extended || '',
                        HALF_WIDTH_EXTENDED: recorded.halfWidthExtended || '',
                        VIDEOTYPE: recorded.videoType || '',
                        VIDEORESOLUTION: recorded.videoResolution || '',
                        VIDEOSTREAMCONTENT:
                            typeof recorded.videoStreamContent === 'number'
                                ? recorded.videoStreamContent.toString(10)
                                : '',
                        VIDEOCOMPONENTTYPE:
                            typeof recorded.videoComponentType === 'number'
                                ? recorded.videoComponentType.toString(10)
                                : '',
                        AUDIOSAMPLINGRATE:
                            typeof recorded.audioSamplingRate === 'number'
                                ? recorded.audioSamplingRate.toString(10)
                                : '',
                        AUDIOCOMPONENTTYPE:
                            typeof recorded.audioComponentType === 'number'
                                ? recorded.audioComponentType.toString(10)
                                : '',
                        CHANNELID: typeof recorded.channelId === 'number' ? recorded.channelId.toString(10) : '',
                        SERVICEID: recordedServiceId === null ? '' : recordedServiceId.toString(10),
                        CHANNELNAME: typeof channel.name === 'string' ? channel.name : '',
                        HALF_WIDTH_CHANNELNAME: typeof channel.halfWidthName === 'string' ? channel.halfWidthName : '',
                        GENRE1: typeof recorded.genre1 === 'number' ? recorded.genre1.toString(10) : '',
                        SUBGENRE1: typeof recorded.subGenre1 === 'number' ? recorded.subGenre1.toString(10) : '',
                        GENRE2: typeof recorded.genre2 === 'number' ? recorded.genre2.toString(10) : '',
                        SUBGENRE2: typeof recorded.subGenre2 === 'number' ? recorded.subGenre2.toString(10) : '',
                        GENRE3: typeof recorded.genre3 === 'number' ? recorded.genre3.toString(10) : '',
                        SUBGENRE3: typeof recorded.subGenre3 === 'number' ? recorded.subGenre3.toString(10) : '',
                        START_AT: recorded.startAt.toString(10),
                        END_AT: recorded.endAt.toString(10),
                        DROPLOG_ID: recorded.dropLogFile?.id.toString(10) || '',
                        DROPLOG_PATH: recorded.dropLogFile?.filePath || '',
                        ERROR_CNT: recorded.dropLogFile?.errorCnt.toString(10) || '',
                        DROP_CNT: recorded.dropLogFile?.dropCnt.toString(10) || '',
                        SCRAMBLING_CNT: recorded.dropLogFile?.scramblingCnt.toString(10) || '',
                    },
                },
            });
        } catch (err) {
            if (outputFilePath !== null) this.fileManager.release(outputFilePath);
            throw err;
        }
        this.referenceScope?.trackChild(this.childProcess);

        // タイムアウト設定
        this.timerId = setTimeout(
            async () => {
                if (this.encodeOption === null) {
                    return;
                }

                this.log.encode.error(`encode process is time out: ${this.encodeOption.encodeId} ${outputFilePath}`);
                await this.cancel();
            },
            recorded.duration *
                (typeof encodeCmd.rate === 'undefined' ? EncoderModel.DEFAULT_TIMEOUT_RATE : encodeCmd.rate),
        );

        /**
         * プロセスの設定
         */
        // debug 用 (失敗したときだけ error として出し直せるよう直近の内容も控えておく)
        if (this.childProcess.stderr !== null) {
            this.childProcess.stderr.on('data', data => {
                const text = String(data);
                this.log.encode.debug(text);
                this.addStderrLog(text);
            });
        }

        // stdoutのoutput報告はprobe成功に依存させず、spawn直後から収集する。
        this.childProcess.stdout?.on('data', data => {
            try {
                this.updateEncodingProgressInfo(data);
            } catch (err) {
                this.log.encode.error(err);
            }
        });
        // exitではなくcloseを待つ。最後のstdout報告と子のstdio終了を取りこぼさない。
        this.childProcess.once('close', (code, signal) => {
            if (this.stdoutBuffer.length > 0) this.updateEncodingProgressInfo('\n');
            void this.childEndProcessing(code, signal, outputFilePath, inputFilePath).catch(err => {
                this.log.encode.error(err);
            });
        });
    }

    /**
     * mode で指定されたエンコードプリセット設定を探す
     * まず id (省略時は name を id とみなす) の一致で探し、見つからなければ name の一致で探す
     * @param mode: string プリセット識別子 (id または name)
     * @return エンコードプリセット設定 | undefined
     */
    private findEncodeCmd(mode: string): IConfigFile['encode'][number] | undefined {
        const encodeList = this.configure.getConfig().encode;

        const byId = encodeList.find(enc => {
            return (typeof enc.id === 'undefined' ? enc.name : enc.id) === mode;
        });
        if (typeof byId !== 'undefined') {
            return byId;
        }

        return encodeList.find(enc => {
            return enc.name === mode;
        });
    }

    /**
     * queueItem で指定された dir パスを取得する
     * @param queueItem: EncodeOption
     * @return string
     */
    private async getDirPath(queueItem: EncodeOption): Promise<string> {
        const parentDir = this.videoUtil.getParentDirPath(queueItem.parentDir);
        if (parentDir === null) {
            this.log.encode.error(`parent dir config is not found: ${queueItem.parentDir}`);
            throw new Error('parentDirIsNotFound');
        }

        if (typeof queueItem.directory !== 'undefined' && queueItem.directory.length > 0) {
            const recorded = await this.recordedDB.findId(queueItem.recordedId);
            if (recorded !== null) {
                queueItem.directory = await this.recodingUtil.formatFilePathString(queueItem.directory, recorded);
            }
        }

        return typeof queueItem.directory === 'undefined' ? parentDir : path.join(parentDir, queueItem.directory);
    }

    /**
     * エンコード進捗情報更新
     * @param data: エンコードプロセスの標準出力
     * @param encodeId: apid.EncodeId
     */
    private updateEncodingProgressInfo(data: any): void {
        if (this.encodeOption === null) {
            return;
        }

        this.stdoutBuffer += String(data);
        const logs = this.stdoutBuffer.split(/\r?\n/);
        // 最後の要素は改行されていない未完成の JSON として保持する
        this.stdoutBuffer = logs.pop() ?? '';
        if (this.stdoutBuffer.length > 1024 * 1024) this.stdoutBuffer = '';

        for (const line of logs) {
            const trimmed = line.trim();
            if (trimmed.length > 0) {
                let log: any;
                try {
                    log = JSON.parse(trimmed);
                } catch (err: any) {
                    // 外部コマンドのログが混ざっても、後続の JSON を捨てない
                    continue;
                }
                this.log.encode.debug(log);
                if (log.type === 'progress' && typeof log.percent === 'number' && typeof log.log === 'string') {
                    this.progressInfo = {
                        percent: log.percent,
                        log: log.log,
                    };

                    // エンコード進捗変更通知
                    this.encodeEvent.emitUpdateEncodeProgress();
                } else if (log.type === 'output' && typeof log.path === 'string') {
                    // 出力先を自分で決めるエンコードコマンド (Amatsukaze 連携など) が
                    // 実際に書き出したファイルを伝えてくる。以降はこちらを結果として扱う
                    this.reportedOutputFilePath = log.path;
                }
            }
        }
    }

    /**
     * エンコードプロセスの標準エラー出力を控える。
     * 進捗表示で際限なく流れてくるため直近 EncoderModel.STDERR_LOG_LINES 行だけ残す
     * @param text: string
     */
    private addStderrLog(text: string): void {
        for (const line of text.split(/\r?\n/)) {
            const trimmed = line.trim();
            if (trimmed.length === 0) {
                continue;
            }
            this.stderrLogs.push(trimmed);
        }

        if (this.stderrLogs.length > EncoderModel.STDERR_LOG_LINES) {
            this.stderrLogs = this.stderrLogs.slice(this.stderrLogs.length - EncoderModel.STDERR_LOG_LINES);
        }
    }

    /**
     * 控えておいた標準エラー出力を error として出す。
     * 標準エラーは debug でしか残らないため、失敗時はここで出さないと
     * 終了コードだけが記録に残り原因が分からなくなる
     */
    private logStderr(): void {
        if (this.stderrLogs.length === 0) {
            return;
        }

        this.log.encode.error(`encode process stderr (last ${this.stderrLogs.length} lines):`);
        for (const line of this.stderrLogs) {
            this.log.encode.error(`  ${line}`);
        }
    }

    /**
     * エンコードプロセス終了処理
     * @param code number | null
     * @param signal NodeJS.Signals | null
     * @param outputFilePath 出力先をファイルパス
     * @param queueItem EncodeQueueItem
     */
    private async childEndProcessing(
        code: number | null,
        signal: NodeJS.Signals | null,
        reservedOutputFilePath: string | null,
        inputFilePath: string,
    ): Promise<void> {
        const scope = this.referenceScope;
        this.referenceScope = null;
        let handedOff = false;
        try {
            // exit code
            this.log.encode.info(`exit code: ${code}, signal: ${signal}`);

            // タイムアウトタイマークリア
            if (this.timerId !== null) {
                clearTimeout(this.timerId);
                this.timerId = null;
            }

            // エンコードプロセスが実際の出力先を伝えてきた場合はそちらを採用する
            const outputFilePath = this.reportedOutputFilePath ?? reservedOutputFilePath;
            const outputSafe =
                outputFilePath === null ||
                (await this.isDistinctOutput(inputFilePath, outputFilePath, reservedOutputFilePath));
            if (this.reportedOutputFilePath !== null && this.reportedOutputFilePath !== reservedOutputFilePath) {
                this.log.encode.info(`use reported output file path: ${this.reportedOutputFilePath}`);
            }

            if (this.encodeOption === null) {
                this.log.encode.error('encodeOptionIsNull');

                return;
            }

            let isError = true;
            if (this.isCanceld === true) {
                // キャンセルされた
                this.log.encode.info(`canceld encode: ${this.encodeOption.encodeId}`);
            } else if (code !== 0) {
                // エンコードが正常終了しなかった
                this.log.encode.error(`encode failed: ${this.encodeOption.encodeId} ${outputFilePath}`);
                this.logStderr();
            } else if (!outputSafe || (await this.isValidOutputFile(outputFilePath)) === false) {
                // 終了コードは 0 だが出力ファイルが壊れている (下記 isValidOutputFile 参照)
                this.log.encode.error(`encode output is broken: ${this.encodeOption.encodeId} ${outputFilePath}`);
                this.logStderr();
            } else {
                // エンコード正常終了
                this.log.encode.info(`Successfully encoded: ${this.encodeOption.encodeId} ${outputFilePath}`);

                isError = false;
            }

            if (isError === true) {
                // 出力ファイルを削除
                // 任意のreported pathは失敗処理で削除しない。予約済みで別inodeの出力だけ。
                if (
                    this.stillAdmitted?.() !== false &&
                    outputFilePath !== null &&
                    outputSafe &&
                    outputFilePath === reservedOutputFilePath
                ) {
                    this.log.encode.info(`delete encode output file: ${outputFilePath}`);
                    // close済みかつ予約保持中に限る。外部プロセスとのpath置換は原子的には防げない。
                    if (
                        (await this.isDistinctOutput(inputFilePath, outputFilePath, reservedOutputFilePath)) &&
                        this.stillAdmitted?.() !== false
                    ) {
                        await FileUtil.unlink(outputFilePath).catch(err => {
                            this.log.encode.error(`delete encode output file failed: ${outputFilePath}`);
                            this.log.encode.error(err);
                        });
                    }
                }
            }

            // エンコードプロセスの終了を通知
            const releaseReference = scope === null ? undefined : () => scope.finish();
            handedOff = this.listener.emit(EncoderModel.ENCODE_FINISH_EVENT, isError, outputFilePath, releaseReference);
            this.listener.removeAllListeners();
        } finally {
            if (reservedOutputFilePath !== null) this.fileManager.release(reservedOutputFilePath);
            if (!handedOff && scope !== null) await scope.finish().catch(err => this.log.encode.error(err));
        }
    }

    /** 表記 (大文字小文字や別名) が違っても、同じディレクトリなら true。 */
    private async isSameDirectory(a: string, b: string): Promise<boolean> {
        if (path.resolve(a) === path.resolve(b)) return true;
        const [x, y] = await Promise.all([
            fs.promises.stat(a, { bigint: true }),
            fs.promises.stat(b, { bigint: true }),
        ]);
        return x.ino !== 0n && x.dev === y.dev && x.ino === y.ino;
    }

    /**
     * 出力が元TSのaliasや予約ディレクトリ外なら登録・削除しない。
     * 出力先を予約しないコマンド (suffix 無し) は、申告されたファイルをそのまま扱う。
     */
    private async isDistinctOutput(input: string, output: string, reserved: string | null): Promise<boolean> {
        try {
            if (path.resolve(input) === path.resolve(output)) return false;
            if (reserved !== null && !(await this.isSameDirectory(path.dirname(output), path.dirname(reserved))))
                return false;
            const [source, target] = await Promise.all([fs.promises.stat(input), fs.promises.lstat(output)]);
            return target.isFile() && (source.dev !== target.dev || source.ino !== target.ino);
        } catch {
            return false;
        }
    }

    /**
     * エンコード結果のファイルが動画として成立しているか調べる。
     *
     * 終了コードだけでは成否を判定できない。保存先の空き容量が尽きた場合、外部エンコーダ
     * (Amatsukaze / tsreplace など) は書き込みに失敗しても終了コード 0 で終わることがあり、
     * 0 バイト〜数百バイトの出力が「成功」として DB に登録されてしまう。
     * `removeOriginal` が有効なら元の TS まで消えるため、ここで弾く必要がある
     * @param outputFilePath: string | null 出力先 (null = 出力ファイルを作らないエンコード)
     * @return Promise<boolean> 動画として成立していれば true を返す
     */
    private async isValidOutputFile(outputFilePath: string | null): Promise<boolean> {
        if (outputFilePath === null) {
            return true;
        }

        try {
            const stats = await FileUtil.stat(outputFilePath);
            if (stats.size < EncoderModel.MIN_OUTPUT_FILE_SIZE) {
                this.log.encode.error(
                    `encode output file is too small: ${outputFilePath} (${stats.size} bytes)。` +
                        '保存先の空き容量を確認してください',
                );

                return false;
            }
        } catch (err: any) {
            this.log.encode.error(`encode output file is not found: ${outputFilePath}`);
            this.log.encode.error(err);

            return false;
        }

        return true;
    }

    /**
     * キャンセル処理
     */
    public async cancel(): Promise<void> {
        if (this.encodeOption === null) {
            return;
        }

        this.log.encode.info(`cancel encode: ${this.encodeOption.encodeId}`);

        // プロセスが実行されていれば削除する
        if (this.childProcess !== null) {
            this.log.encode.info(
                `kill encode process encodeId: ${this.encodeOption.encodeId}, pid: ${this.childProcess.pid}`,
            );

            this.isCanceld = true;
            const isAmatsukazeTool = this.childProcess.spawnargs.join(' ').includes('AmatsukazeEncodeTool');
            await ProcessUtil.kill(this.childProcess, 500, isAmatsukazeTool === true ? 8000 : 0).catch(err => {
                this.log.encode.error(`kill encode process failed: ${this.encodeOption?.encodeId}`);
                this.log.encode.error(err);
            });
        }
    }

    /**
     * セットされたエンコードオプションを返す
     * @returns EncodeOption | null
     */
    public getEncodeOption(): EncodeOption | null {
        return this.encodeOption;
    }

    /**
     * エンコードの進捗情報を返す
     * @returns EncodeProgressInfo | null
     */
    public getProgressInfo(): EncodeProgressInfo | null {
        return this.progressInfo;
    }

    /**
     * encodeId を返す
     * @returns apid.EncodeId | null
     */
    public getEncodeId(): apid.EncodeId | null {
        return this.encodeOption === null ? null : this.encodeOption.encodeId;
    }
}

namespace EncoderModel {
    export const ENCODE_FINISH_EVENT = 'encodeFinishEvent';
    export const ENCODE_PRIPORITY = 10;
    export const DEFAULT_TIMEOUT_RATE = 4.0;
    /**
     * 成功とみなす出力ファイルの最小サイズ (byte)。
     * ディスクフル時の出力は 0 バイト〜数百バイトになるため、
     * 最短の番組でも確実に超える 1MiB を下限にする
     */
    export const MIN_OUTPUT_FILE_SIZE = 1024 * 1024;
    /**
     * 失敗時に error として出し直す標準エラー出力の保持行数。
     * エンコーダの標準エラーは進捗表示で流れ続けるため通常は debug でしか残さないが、
     * それだと失敗時に終了コードしか記録が残らず原因が追えない
     */
    export const STDERR_LOG_LINES = 20;
}

export default EncoderModel;
