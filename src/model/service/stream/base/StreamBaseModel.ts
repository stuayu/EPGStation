import * as events from 'events';
import * as fs from 'fs';
import { inject, injectable } from 'inversify';
import * as path from 'path';
import internal from 'stream';
import * as apid from '../../../../../api';
import FileUtil from '../../../../util/FileUtil';
import IConfigFile from '../../../IConfigFile';
import IPlaybackSessionManageModel, { PlaybackDiagnosticInput } from '../../playback/IPlaybackSessionManageModel';
import { PlaybackStreamContext, StreamStopReason } from '../manager/IStreamManageModel';
import { appendStderrTail, redactStderrTail } from '../../playback/PlaybackDiagnosticRedaction';
import IConfiguration from '../../../IConfiguration';
import ILogger from '../../../ILogger';
import ILoggerModel from '../../../ILoggerModel';
import IEncodeProcessManageModel from '../../encode/IEncodeProcessManageModel';
import ISocketIOManageModel from '../../socketio/ISocketIOManageModel';
import IHLSFileDeleterModel from '../util/IHLSFileDeleterModel';
import IStreamBaseModel, { LiveStreamInfo, RecordedStreamInfo } from './IStreamBaseModel';
import {
    INITIAL_HLS_OUTPUT_WARNING_DELAY_MS,
    shouldWarnInitialHlsOutput,
} from '../../../../util/InitialHlsOutputWarning';

@injectable()
abstract class StreamBaseModel<T> implements IStreamBaseModel<T> {
    protected config: IConfigFile;
    protected log: ILogger;
    protected processManager: IEncodeProcessManageModel;
    protected fileDeleter: IHLSFileDeleterModel;
    protected processOption: T | null = null;
    protected configMode: number | null = null;

    private playbackManager?: IPlaybackSessionManageModel;
    private playbackContext?: PlaybackStreamContext;
    private playbackStreamId: number | null = null;
    private stopReason: StreamStopReason = 'upstream-end';
    private firstOutput = false;
    private stopping = false;
    private stderrTail: Buffer = Buffer.alloc(0);
    private outputObserver: internal.Transform | null = null;
    private socketIO: ISocketIOManageModel;
    private emitter: events.EventEmitter = new events.EventEmitter();
    private isEnableStream: boolean = false;
    private streamCheckTimer: NodeJS.Timeout | null = null;
    private streamStopTimer: NodeJS.Timeout | null = null;
    private initialHlsOutputWarningTimer: NodeJS.Timeout | null = null;
    private hasInitialHlsOutput: boolean = false;

    constructor(
        @inject('IConfiguration') configure: IConfiguration,
        @inject('ILoggerModel') logger: ILoggerModel,
        @inject('IStreamProcessManageModel') processManager: IEncodeProcessManageModel,
        @inject('IHLSFileDeleterModel') fileDeleter: IHLSFileDeleterModel,
        @inject('ISocketIOManageModel') socketIO: ISocketIOManageModel,
    ) {
        this.config = configure.getConfig();
        this.log = logger.getLogger();
        this.processManager = processManager;
        this.fileDeleter = fileDeleter;
        this.socketIO = socketIO;
    }

    /**
     * stream 生成に必要な情報を渡す
     * @param option: LiveStreamOption
     */
    public setOption(option: T, mode: number): void {
        this.processOption = option;
        this.configMode = mode;
    }

    public setPlaybackSession(
        manager: IPlaybackSessionManageModel,
        context: PlaybackStreamContext,
        streamId: number,
    ): void {
        this.playbackManager = manager;
        this.playbackContext = context;
        this.playbackStreamId = streamId;
    }

    public getStopReason(): StreamStopReason {
        return this.stopReason;
    }

    /** 停止処理が始まった後は理由を上書きしない (クライアント切断などの理由を後追いの exit で潰さない) */
    protected setStopReason(reason: StreamStopReason): void {
        if (this.stopping === false) this.stopReason = reason;
    }

    protected diagnostic(input: PlaybackDiagnosticInput): void {
        if (this.playbackManager && this.playbackContext) {
            this.playbackManager.emit(this.playbackContext.playbackSessionId, this.playbackContext.generation, {
                ...input,
                streamId: this.playbackStreamId,
            });
        }
    }

    /** 実際に選ばれたライブ上流を世代の診断既定値にする。 */
    protected setPlaybackBackend(backendId: string): void {
        if (this.playbackManager && this.playbackContext) {
            this.playbackManager.attachBackend(
                this.playbackContext.playbackSessionId,
                this.playbackContext.generation,
                backendId,
            );
        }
    }

    protected recordStderr(chunk: Buffer): void {
        this.stderrTail = appendStderrTail(this.stderrTail, chunk);
    }

    protected recordEncoderFailure(code: number | null, signal: NodeJS.Signals | null): void {
        if (this.stopping || code === 0 || (code === null && signal === null)) return;
        this.diagnostic({
            origin: 'encoder',
            severity: 'error',
            certainty: 'confirmed',
            errorCode: 'ENCODER_EXIT',
            message: 'エンコーダが異常終了しました',
            detail: { exitCode: code, signal, stderrTail: redactStderrTail(this.stderrTail) },
            recoverable: true,
            retryable: true,
            resolved: false,
        });
    }

    protected recordEncoderStartFailure(): void {
        this.diagnostic({
            origin: 'encoder',
            severity: 'error',
            certainty: 'confirmed',
            errorCode: 'ENCODER_START_FAILED',
            message: 'エンコーダを起動できませんでした',
            recoverable: true,
            retryable: true,
            resolved: false,
        });
    }

    /**
     * エンコードプロセスの生成失敗を分類する。枠不足 (同時配信数の上限) は STREAM_LIMIT_REACHED、それ以外は起動失敗
     * @param err: unknown 生成時の例外
     */
    protected recordEncoderCreateFailure(err: unknown): void {
        if (err instanceof Error && err.message === 'EncodeProcessManageModelCreateError') {
            this.diagnostic({
                origin: 'server',
                severity: 'error',
                certainty: 'confirmed',
                errorCode: 'STREAM_LIMIT_REACHED',
                message: '同時配信数の上限に達しています',
                recoverable: true,
                retryable: true,
                resolved: false,
            });
        } else {
            this.recordEncoderStartFailure();
        }
    }

    protected recordFirstOutput(): void {
        if (this.firstOutput) return;
        this.firstOutput = true;
        this.diagnostic({
            origin: 'server',
            severity: 'info',
            certainty: 'confirmed',
            errorCode: 'STREAM_FIRST_OUTPUT',
            message: '配信データの出力を開始しました',
            recoverable: true,
            retryable: false,
            resolved: false,
        });
    }

    protected observeOutput(source: internal.Readable): internal.Readable {
        if (this.outputObserver === null) {
            this.outputObserver = new internal.Transform({
                transform: (chunk, _encoding, callback) => {
                    this.recordFirstOutput();
                    callback(null, chunk);
                },
            });
            source.pipe(this.outputObserver);
        }
        return this.outputObserver;
    }

    public abstract start(streamId: apid.StreamId): Promise<void>;

    /**
     * HLS Stream に使用するディレクトリの使用準備をする
     * @return Promise<void>
     */
    protected async prepStreamDir(streamId: apid.StreamId): Promise<void> {
        await this.checkStreamDir();

        // ゴミファイルを削除
        this.fileDeleter.setOption({
            streamId: streamId,
            streamFilePath: this.config.streamFilePath,
        });
        await this.fileDeleter.deleteAllFiles();
    }

    /**
     * HLS Stream に使用するディレクトリのチェックをする
     * ディレクトリが存在しなければ生成する
     * @return Promise<void>
     */
    private async checkStreamDir(): Promise<void> {
        // streamFilePath の存在チェック
        try {
            await FileUtil.access(this.config.streamFilePath, fs.constants.R_OK | fs.constants.W_OK);
        } catch (err: any) {
            if (typeof err.code !== 'undefined' && err.code === 'ENOENT') {
                // ディレクトリが存在しないので作成する
                this.log.stream.info(`mkdirp: ${this.config.streamFilePath}`);
                await FileUtil.mkdir(this.config.streamFilePath);
            } else {
                // アクセス権に Read or Write が無い
                this.log.stream.fatal(`dir permission error: ${this.config.streamFilePath}`);
                this.log.stream.fatal(err);
                throw err;
            }
        }
    }

    /**
     * ストリームを停止
     * @return Promise<void>
     */
    public async stop(): Promise<void> {
        this.stopping = true;
        if (this.streamCheckTimer !== null) {
            clearInterval(this.streamCheckTimer);
            this.streamCheckTimer = null;
        }

        this.clearInitialHlsOutputWarningTimer();
        if (this.outputObserver !== null) {
            this.outputObserver.destroy();
            this.outputObserver = null;
        }

        if (this.streamStopTimer !== null) {
            clearTimeout(this.streamStopTimer);
        }

        this.emitExitStream();
        this.emitter.removeAllListeners(StreamBaseModel.EXIT_EVENT);
    }

    public abstract getStream(): internal.Readable;
    public abstract getInfo(): LiveStreamInfo | RecordedStreamInfo;
    protected abstract getStreamType(): apid.StreamType;

    /**
     * ストリーム終了イベントへ登録
     * @param callback: () => void
     */
    public setExitStream(callback: () => void): void {
        this.emitter.once(StreamBaseModel.EXIT_EVENT, async () => {
            try {
                callback();
            } catch (err: any) {
                this.log.stream.error('exit stream callback error');
                this.log.stream.error(err);
            }
        });
    }

    /**
     * ストリーム終了イベント発行
     */
    protected emitExitStream(): void {
        this.emitter.emit(StreamBaseModel.EXIT_EVENT);
    }

    /**
     * HLS stream が有効になったかチェックする
     * @param streamId: apid.StreamId
     */
    protected startCheckStreamEnable(streamId: apid.StreamId): void {
        if (this.streamCheckTimer !== null && this.getStreamType().includes('HLS') === false) {
            return;
        }

        this.log.stream.info(`start check stream file: ${streamId}`);
        this.streamCheckTimer = setInterval(async () => {
            let fileList: string[];
            try {
                fileList = await FileUtil.readDir(this.config.streamFilePath);
            } catch (err: any) {
                this.log.stream.error(`get stream files list error: ${streamId} ${this.config.streamFilePath}`);
                if (this.streamCheckTimer !== null) {
                    clearInterval(this.streamCheckTimer);
                    this.streamCheckTimer = null;
                }

                return;
            }

            const parentPlayListName = `stream${streamId}.m3u8`;
            const childPlayListName = `stream${streamId}-child.m3u8`;
            const subtitlePlayListName = `stream${streamId}-child_vtt.m3u8`;

            let hasParentPlayList = false;
            let hasChildPlayList = false;
            let hasSubtitlePlayList = false;
            let fileCnt = 0;
            for (const f of fileList) {
                if (f.match(`stream${streamId}`)) {
                    if (f.match(/.m3u8/)) {
                        if (f === parentPlayListName) {
                            hasParentPlayList = true;
                        } else if (f === childPlayListName) {
                            hasChildPlayList = true;
                        } else if (f === subtitlePlayListName) {
                            hasSubtitlePlayList = true;
                        }
                    } else if (!!f.match(/.vtt/) === false) {
                        fileCnt += 1;
                    }
                }
            }

            if (hasParentPlayList === true && fileCnt >= 2) {
                if (hasChildPlayList === true && hasSubtitlePlayList) {
                    // parentPlayList に字幕用のプレイリスト情報を追加する
                    await this.addSubtitleInfoToParentPlaylist(parentPlayListName, subtitlePlayListName).catch(err => {
                        this.log.stream.error('failed to add subtitle info');
                        this.log.stream.error(err);
                    });
                }

                if (this.streamCheckTimer !== null) {
                    clearInterval(this.streamCheckTimer);
                    this.streamCheckTimer = null;
                }
                this.isEnableStream = true;
                this.recordFirstOutput();
                this.log.stream.info(`enable stream: ${streamId}`);
                this.socketIO.notifyClient();
            }
        }, 100);
    }

    /**
     * parentPlayList に字幕用のプレイリスト情報を追加する
     * @param parentPlayListName: string 親プレイリスト名
     * @param subtitlePlayListName: string 字幕プレイリスト名
     */
    private async addSubtitleInfoToParentPlaylist(
        parentPlayListName: string,
        subtitlePlayListName: string,
    ): Promise<void> {
        const parentPlayListPath = path.join(this.config.streamFilePath, parentPlayListName);
        const file = await FileUtil.readFile(parentPlayListPath);
        const lines = file.split(/\n/);

        // 字幕プレイリスト情報挿入
        const subtitleInfo = `#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subtitle",NAME="Japanese",DEFAULT=YES,LANGUAGE="jp",URI="${subtitlePlayListName}"`;
        for (let i = 0; i < lines.length; i++) {
            if (lines[i].includes('#EXT-X-STREAM-INF') === true) {
                lines[i] += ',SUBTITLES="subtitle"';
                lines.splice(i, 0, subtitleInfo);
                break;
            }
        }

        // 親プレイリストへ書き込み
        await FileUtil.writeFile(parentPlayListPath, lines.join('\n'));
    }

    /**
     * ストリームが有効か
     */
    protected isEnable(): boolean {
        return this.isEnableStream;
    }

    /**
     * ストリームを有効状態にする
     * in-memory HLS などファイル監視 (startCheckStreamEnable) を経由しない配信で使用する
     * @param streamId: apid.StreamId
     */
    protected markEnable(streamId: apid.StreamId): void {
        if (this.isEnableStream === true) {
            return;
        }

        this.isEnableStream = true;
        this.log.stream.info(`enable stream: ${streamId}`);
        this.socketIO.notifyClient();
    }

    /**
     * in-memory HLS の初回セグメント待ち診断タイマーを開始する
     *
     * **init の到着では解除しない**。`-movflags empty_moov` を使う cmd では
     * init (ftyp+moov) だけが先に出て、その後のフラグメントが 1 つも来ない状態が起こりうるため、
     * init で解除すると「セグメントが 1 本もできないまま破棄される」症状を取り逃がす
     * @param streamId: apid.StreamId
     * @param streamKind: string ライブまたは録画済み
     */
    protected startInitialHlsOutputWarningTimer(streamId: apid.StreamId, streamKind: string): void {
        this.clearInitialHlsOutputWarningTimer();
        this.hasInitialHlsOutput = false;
        const startedAtMs = Date.now();
        this.initialHlsOutputWarningTimer = setTimeout(() => {
            this.initialHlsOutputWarningTimer = null;
            if (
                shouldWarnInitialHlsOutput(
                    Date.now(),
                    startedAtMs,
                    this.hasInitialHlsOutput,
                    INITIAL_HLS_OUTPUT_WARNING_DELAY_MS,
                ) === true
            ) {
                this.diagnostic({
                    origin: 'packager',
                    severity: 'warning',
                    certainty: 'confirmed',
                    errorCode: 'HLS_SEGMENT_TIMEOUT',
                    message: '15 秒経っても最初の HLS セグメントが届きません',
                    detail: { waitSeconds: 15 },
                    recoverable: true,
                    retryable: true,
                    resolved: false,
                });
                this.log.stream.warn(
                    `in-memory HLS 初回出力待ち警告: ${streamKind} stream ${streamId} は ` +
                        `${INITIAL_HLS_OUTPUT_WARNING_DELAY_MS / 1000} 秒待っても最初のセグメントが届きません。` +
                        'エンコードコマンドの最終段が出力を始めていない可能性があります。' +
                        'cmd を手で実行して出力が出るか、パイプの各段 (tsreadex / エンコーダ / ffmpeg) が ' +
                        'CPU を使っているかを確認してください。' +
                        'probe 設定 (rigaya 系の --input-analyze / --input-probesize、' +
                        'ffmpeg の -analyzeduration / -probesize) が長い場合は出力開始が遅れます',
                );
            }
        }, INITIAL_HLS_OUTPUT_WARNING_DELAY_MS);
    }

    /**
     * in-memory HLS の初回セグメント到着を記録する
     */
    protected markInitialHlsOutput(): void {
        this.recordFirstOutput();
        this.hasInitialHlsOutput = true;
        this.clearInitialHlsOutputWarningTimer();
    }

    /**
     * in-memory HLS の初回出力待ち診断タイマーを解除する
     */
    private clearInitialHlsOutputWarningTimer(): void {
        if (this.initialHlsOutputWarningTimer !== null) {
            clearTimeout(this.initialHlsOutputWarningTimer);
            this.initialHlsOutputWarningTimer = null;
        }
    }

    /**
     * 一定時間内に stream 保持要求が来なかったら停止するようにタイマーをセットする
     */
    protected setStopTimer(): void {
        if (this.streamStopTimer !== null) {
            clearTimeout(this.streamStopTimer);
        }

        this.streamStopTimer = setTimeout(async () => {
            this.setStopReason('keep-timeout');
            await this.stop().catch(err => {
                this.log.stream.error('stop stream error');
                this.log.stream.error(err);
            });
        }, 15 * 1000);
    }

    /**
     * stream 保持要求
     */
    public keep(): void {
        this.setStopTimer();
    }
}

namespace StreamBaseModel {
    // 視聴中の配信 (ライブ・録画済みストリーミング) は、バックグラウンドで行われる
    // 録画済みファイルのエンコード (EncoderModel.ENCODE_PRIPORITY = 10) よりも優先されるべき、
    // という考えから設定していた値。
    // 現在 EncodeProcessManageModel はプリエンプション (kill による枠の奪い合い) を行わないため、
    // この値と EncoderModel.ENCODE_PRIPORITY の大小関係は実際の比較には使用されない。
    // 将来的にプリエンプションのようなポリシーを再導入する余地を残すため、値自体は変更していない。
    export const ENCODE_PROCESS_PRIORITY = 100;
    export const EXIT_EVENT = 'exitEvent';
}

export default StreamBaseModel;
