import { ChildProcess, spawn } from 'child_process';
import { EventEmitter } from 'events';
import { inject, injectable } from 'inversify';
import { StringDecoder } from 'string_decoder';
import ILogger from '../../ILogger';
import ILoggerModel from '../../ILoggerModel';
import { registerChildProcess } from '../../../util/ChildProcessRegistry';
import IDlnaSidecarClient, { DlnaSidecarCallOption, DlnaSidecarClientOption } from './IDlnaSidecarClient';
import {
    DLNA_SIDECAR_ERROR_CODE,
    DlnaSidecarError,
    DlnaSidecarErrorBody,
    DlnaSidecarErrorCode,
    DlnaSidecarErrorData,
    DlnaSidecarMethod,
    DlnaSidecarNotification,
    DlnaSidecarPlaybackNotification,
    DlnaSidecarParams,
    DlnaSidecarResults,
    isDlnaSidecarRemoteErrorCode,
    parseDlnaSidecarLine,
} from './DlnaSidecarProtocol';

/** 応答待ちの呼び出し 1 件 */
interface PendingCall {
    method: string;
    resolve: (value: unknown) => void;
    reject: (error: DlnaSidecarError) => void;
    timer: ReturnType<typeof setTimeout> | null;
    detachAbort: (() => void) | null;
}

/** 起動オプションの既定値を埋めたもの */
interface ResolvedOption {
    maxLineBytes: number;
    restartBaseDelayMs: number;
    restartMaxDelayMs: number;
    stopTimeoutMs: number;
}

/** 子プロセス 1 個ぶんの入出力の状態。前の子プロセスの残りの出力が次の子プロセスの状態を壊さないよう、子ごとに持つ */
interface ChildIoState {
    stdoutChunks: Buffer[];
    stdoutBytes: number;
    stdoutOverflowed: boolean;
    stderrDecoder: StringDecoder;
    stderrRemainder: string;
}

/**
 * 環境変数の注入値を反映した子プロセス用の環境を作る。undefined の項目は子プロセスから未設定にする。
 * @param extra: 注入する環境変数
 * @return NodeJS.ProcessEnv
 */
const buildEnv = (extra: Record<string, string | undefined> | undefined): NodeJS.ProcessEnv => {
    const env: NodeJS.ProcessEnv = { ...process.env };
    for (const [key, value] of Object.entries(extra ?? {})) {
        if (value === undefined) {
            delete env[key];
        } else {
            env[key] = value;
        }
    }

    return env;
};

/**
 * 例外から説明文を取り出す
 * @param error: unknown
 * @return string
 */
const errorMessage = (error: unknown): string => {
    return error instanceof Error ? error.message : String(error);
};

/**
 * 子プロセスの終了 (close / error) を待つ
 * @param child: ChildProcess
 * @return Promise<void>
 */
const waitForClose = (child: ChildProcess): Promise<void> => {
    return new Promise<void>(resolve => {
        child.once('close', () => resolve());
        child.once('error', () => resolve());
    });
};

/**
 * DLNA sidecar (Python 子プロセス) との JSON Lines RPC クライアント。
 * - 要求は stdin の 1 行、応答と通知は stdout の 1 行
 * - stderr はログへ。PYDTCPIP_ を含む行と注入した環境変数の値は伏せる
 * - 異常終了では実行中の呼び出しを SIDECAR_EXITED で reject し、指数バックオフで再起動する
 * - stop() は再起動しない
 */
@injectable()
export default class DlnaSidecarClient extends EventEmitter implements IDlnaSidecarClient {
    /** 1 行の既定上限 (1 MiB) */
    private static readonly DEFAULT_MAX_LINE_BYTES = 1024 * 1024;
    /** 再起動待ちの既定初期値 */
    private static readonly DEFAULT_RESTART_BASE_DELAY_MS = 1000;
    /** 再起動待ちの既定上限 */
    private static readonly DEFAULT_RESTART_MAX_DELAY_MS = 60 * 1000;
    /** stop 時に stdin を閉じてから強制終了するまでの既定待ち */
    private static readonly DEFAULT_STOP_TIMEOUT_MS = 5 * 1000;
    /** この時間以上動いた子プロセスは安定とみなし、連続失敗の回数を 0 に戻す */
    private static readonly STABLE_UPTIME_MS = 60 * 1000;
    /** cancel RPC の応答待ち上限 */
    private static readonly CANCEL_TIMEOUT_MS = 5 * 1000;
    /** stderr の 1 行の上限文字数。超えた行は中身を出さず省略する */
    private static readonly STDERR_MAX_LINE_CHARS = 8192;
    /** この文字列を含む stderr 行は中身を出さない (認証情報の環境変数名が入る可能性がある) */
    private static readonly SECRET_MARKER = 'PYDTCPIP_';
    /** 伏字 */
    private static readonly MASK = '***';

    private readonly log: ILogger;
    private option: DlnaSidecarClientOption | null = null;
    private resolved: ResolvedOption | null = null;
    private child: ChildProcess | null = null;
    private stopping = false;
    private restartTimer: ReturnType<typeof setTimeout> | null = null;
    private consecutiveFailures = 0;
    private restartTotal = 0;
    private spawnedAt = 0;
    private nextId = 1;
    private readonly pending = new Map<number, PendingCall>();
    private secretValues: string[] = [];
    private writeChain: Promise<void> = Promise.resolve();

    /**
     * @param logger: ILoggerModel
     */
    constructor(@inject('ILoggerModel') logger: ILoggerModel) {
        super();
        this.log = logger.getLogger();
    }

    /**
     * 異常終了からの再起動回数
     */
    public get restartCount(): number {
        return this.restartTotal;
    }

    /**
     * 子プロセスが動いていて、停止要求が無いか
     * @return boolean
     */
    public isRunning(): boolean {
        return this.child !== null && this.stopping === false;
    }

    /**
     * sidecar を起動する。起動中または再起動待ちなら何もしない。
     * @param option: DlnaSidecarClientOption
     */
    public start(option: DlnaSidecarClientOption): void {
        if (this.child !== null || this.restartTimer !== null) {
            this.log.system.info('DLNA sidecar は起動済みのため start を無視した');

            return;
        }

        this.option = option;
        this.resolved = {
            maxLineBytes: option.maxLineBytes ?? DlnaSidecarClient.DEFAULT_MAX_LINE_BYTES,
            restartBaseDelayMs: option.restartBaseDelayMs ?? DlnaSidecarClient.DEFAULT_RESTART_BASE_DELAY_MS,
            restartMaxDelayMs: option.restartMaxDelayMs ?? DlnaSidecarClient.DEFAULT_RESTART_MAX_DELAY_MS,
            stopTimeoutMs: option.stopTimeoutMs ?? DlnaSidecarClient.DEFAULT_STOP_TIMEOUT_MS,
        };
        this.stopping = false;
        this.consecutiveFailures = 0;
        this.secretValues = Object.values(option.env ?? {}).filter(
            (value): value is string => typeof value === 'string' && value.length > 0,
        );
        this.spawnChild();
    }

    /**
     * sidecar を停止する。実行中の呼び出しは SIDECAR_STOPPED で reject し、再起動はしない。
     * stdin を閉じて終了を待ち、終わらなければ強制終了する。
     * @return Promise<void> 子プロセスの終了後に解決する
     */
    public async stop(): Promise<void> {
        this.stopping = true;
        const stopTimeoutMs = this.resolved?.stopTimeoutMs ?? DlnaSidecarClient.DEFAULT_STOP_TIMEOUT_MS;
        this.option = null;
        if (this.restartTimer !== null) {
            clearTimeout(this.restartTimer);
            this.restartTimer = null;
        }
        this.rejectAll(DLNA_SIDECAR_ERROR_CODE.STOPPED, 'DLNA sidecar を停止しました');

        const child = this.child;
        if (child === null) {
            return;
        }

        const closed = waitForClose(child);
        try {
            child.stdin?.end();
        } catch {
            // stdin が既に閉じている場合は終了を待つだけでよい
        }
        const killTimer = setTimeout(() => {
            if (child.exitCode === null && child.signalCode === null) {
                child.kill();
            }
        }, stopTimeoutMs);
        try {
            await closed;
        } finally {
            clearTimeout(killTimer);
        }
    }

    /**
     * sidecar の RPC を 1 回呼ぶ。応答待ちがタイムアウトまたは Abort されたときは cancel RPC を送る。
     * @param method: DlnaSidecarMethod
     * @param params: DlnaSidecarParams[M]
     * @param option: DlnaSidecarCallOption
     * @return Promise<DlnaSidecarResults[M]>
     */
    public call<M extends DlnaSidecarMethod>(
        method: M,
        params: DlnaSidecarParams[M],
        option: DlnaSidecarCallOption = {},
    ): Promise<DlnaSidecarResults[M]> {
        return this.request(method, params, option, true) as Promise<DlnaSidecarResults[M]>;
    }

    /**
     * 通知の購読 (EventEmitter の 'event')
     * @param event: 'event'
     * @param listener: 転送イベントを受け取る関数
     * @return this
     */
    public override on(event: 'event', listener: (notification: DlnaSidecarNotification) => void): this;
    public override on(event: 'playback', listener: (notification: DlnaSidecarPlaybackNotification) => void): this;
    public override on(event: string, listener: (...args: never[]) => void): this {
        return super.on(event, listener as (...args: unknown[]) => void);
    }

    /**
     * 通知の購読解除
     * @param event: 'event'
     * @param listener: on で渡した関数
     * @return this
     */
    public override off(event: 'event', listener: (notification: DlnaSidecarNotification) => void): this;
    public override off(event: 'playback', listener: (notification: DlnaSidecarPlaybackNotification) => void): this;
    public override off(event: string, listener: (...args: never[]) => void): this {
        return super.off(event, listener as (...args: unknown[]) => void);
    }

    /**
     * 子プロセスを 1 個起動する。起動に失敗したら再起動の予約をする。
     */
    private spawnChild(): void {
        const option = this.option;
        const resolved = this.resolved;
        if (option === null || resolved === null) {
            return;
        }

        let child: ChildProcess;
        try {
            child = spawn(option.executable, option.args ?? [], {
                cwd: option.cwd,
                env: buildEnv(option.env),
                shell: false,
                windowsHide: true,
                stdio: ['pipe', 'pipe', 'pipe'],
            });
        } catch (error) {
            this.log.system.error(`DLNA sidecar の起動に失敗した: ${this.maskText(errorMessage(error))}`);
            this.consecutiveFailures++;
            this.scheduleRestart();

            return;
        }

        this.child = child;
        // Operator 終了時に一緒に止める (子プロセスの一覧は ChildProcessRegistry が持つ)
        registerChildProcess(child);
        this.spawnedAt = Date.now();
        const io: ChildIoState = {
            stdoutChunks: [],
            stdoutBytes: 0,
            stdoutOverflowed: false,
            stderrDecoder: new StringDecoder('utf8'),
            stderrRemainder: '',
        };

        child.stdout?.on('data', (chunk: Buffer) => this.onStdoutData(io, resolved.maxLineBytes, chunk));
        child.stderr?.on('data', (chunk: Buffer) => this.onStderrData(io, chunk));
        child.stdin?.on('error', (error: NodeJS.ErrnoException) => {
            this.log.system.warn(`DLNA sidecar の stdin でエラー (${error.code ?? 'unknown'})`);
        });
        child.on('error', (error: Error) => this.onChildFinished(child, io, null, null, error));
        child.on('close', (code: number | null, signal: NodeJS.Signals | null) =>
            this.onChildFinished(child, io, code, signal, null),
        );

        this.log.system.info(`DLNA sidecar を起動した (pid=${child.pid ?? 'unknown'})`);
    }

    /**
     * 子プロセスの終了 (または起動エラー) を処理する。同じ子プロセスについて 1 回だけ働く。
     * @param child: ChildProcess
     * @param io: ChildIoState
     * @param code: 終了コード
     * @param signal: 終了シグナル
     * @param error: 起動・実行時のエラー
     */
    private onChildFinished(
        child: ChildProcess,
        io: ChildIoState,
        code: number | null,
        signal: NodeJS.Signals | null,
        error: Error | null,
    ): void {
        if (this.child !== child) {
            return;
        }
        this.child = null;
        this.flushStdout(io, child);
        this.flushStderr(io);

        const uptime = Date.now() - this.spawnedAt;
        if (error !== null) {
            this.log.system.error(`DLNA sidecar でエラーが発生した: ${this.maskText(error.message)}`);
        } else if (this.stopping === true) {
            this.log.system.info(`DLNA sidecar を停止した (code=${code}, signal=${signal})`);
        } else {
            this.log.system.warn(`DLNA sidecar が異常終了した (code=${code}, signal=${signal})`);
        }

        this.rejectAll(
            this.stopping === true ? DLNA_SIDECAR_ERROR_CODE.STOPPED : DLNA_SIDECAR_ERROR_CODE.EXITED,
            this.stopping === true ? 'DLNA sidecar を停止しました' : 'DLNA sidecar が終了しました',
        );

        if (this.stopping === true || this.option === null) {
            return;
        }
        if (uptime >= DlnaSidecarClient.STABLE_UPTIME_MS) {
            this.consecutiveFailures = 0;
        }
        this.consecutiveFailures++;
        this.scheduleRestart();
    }

    /**
     * 連続失敗の回数に応じた待ちの後に再起動を予約する (1 秒、2 秒、4 秒 … 上限 60 秒)
     */
    private scheduleRestart(): void {
        const resolved = this.resolved;
        if (resolved === null) {
            return;
        }
        const delay = Math.min(
            resolved.restartMaxDelayMs,
            resolved.restartBaseDelayMs * 2 ** (this.consecutiveFailures - 1),
        );
        this.log.system.info(`DLNA sidecar を ${delay} ms 後に再起動する (連続失敗 ${this.consecutiveFailures} 回)`);
        this.restartTimer = setTimeout(() => {
            this.restartTimer = null;
            if (this.stopping === true || this.option === null) {
                return;
            }
            this.restartTotal++;
            this.spawnChild();
        }, delay);
    }

    /**
     * stdout のチャンクを行に分ける。上限を超えた行は中身を捨て、改行まで読み飛ばす。
     * @param io: ChildIoState
     * @param maxLineBytes: number
     * @param chunk: Buffer
     */
    private onStdoutData(io: ChildIoState, maxLineBytes: number, chunk: Buffer): void {
        let start = 0;
        while (start < chunk.length) {
            const newline = chunk.indexOf(0x0a, start);
            const end = newline === -1 ? chunk.length : newline;
            if (io.stdoutOverflowed === false) {
                const segment = chunk.subarray(start, end);
                if (io.stdoutBytes + segment.length > maxLineBytes) {
                    io.stdoutOverflowed = true;
                    io.stdoutChunks = [];
                    io.stdoutBytes = 0;
                } else if (segment.length > 0) {
                    io.stdoutChunks.push(segment);
                    io.stdoutBytes += segment.length;
                }
            }
            if (newline === -1) {
                break;
            }
            this.finishStdoutLine(io, maxLineBytes);
            start = newline + 1;
        }
    }

    /**
     * 読み終えた 1 行を処理する (上限超過なら警告だけ出して捨てる)
     * @param io: ChildIoState
     * @param maxLineBytes: number
     */
    private finishStdoutLine(io: ChildIoState, maxLineBytes: number): void {
        if (io.stdoutOverflowed === true) {
            this.log.system.warn(`DLNA sidecar の 1 行が上限 ${maxLineBytes} bytes を超えたため破棄した`);
            io.stdoutOverflowed = false;

            return;
        }
        const text = Buffer.concat(io.stdoutChunks, io.stdoutBytes).toString('utf8').trim();
        io.stdoutChunks = [];
        io.stdoutBytes = 0;
        if (text.length === 0) {
            return;
        }
        this.handleLine(text);
    }

    /**
     * 子プロセス終了時に、改行で終わっていない残りを処理する
     * @param io: ChildIoState
     * @param child: ChildProcess
     */
    private flushStdout(io: ChildIoState, child: ChildProcess): void {
        if (io.stdoutOverflowed === true) {
            this.log.system.warn(
                `DLNA sidecar の 1 行が上限を超えたまま終了したため破棄した (pid=${child.pid ?? 'unknown'})`,
            );
        } else if (io.stdoutBytes > 0) {
            this.log.system.warn(`DLNA sidecar の改行で終わらない行を破棄した (${io.stdoutBytes} bytes)`);
        }
        io.stdoutChunks = [];
        io.stdoutBytes = 0;
        io.stdoutOverflowed = false;
    }

    /**
     * 1 行を解析して、応答・通知へ振り分ける
     * @param text: string
     */
    private handleLine(text: string): void {
        const message = parseDlnaSidecarLine(text);
        if (message === null) {
            this.log.system.warn(`DLNA sidecar の不正な JSON 行を破棄した (${Buffer.byteLength(text, 'utf8')} bytes)`);

            return;
        }
        switch (message.kind) {
            case 'result':
                this.settleResult(message.id, message.result);
                return;
            case 'error':
                this.settleError(message.id, this.toSidecarError(message.error));
                return;
            case 'malformed':
                this.settleError(
                    message.id,
                    new DlnaSidecarError(DLNA_SIDECAR_ERROR_CODE.PROTOCOL, 'DLNA sidecar の応答の形式が不正です'),
                );
                return;
            case 'notification':
                this.emitNotification(message.notification);
                return;
            case 'playback':
                this.emitPlayback(message.notification);
                return;
            case 'ignored':
                this.log.system.debug('DLNA sidecar の未対応の行を無視した');
                return;
        }
    }

    /**
     * 応答を待っている呼び出しへ result を渡す
     * @param id: number
     * @param value: unknown
     */
    private settleResult(id: number, value: unknown): void {
        const entry = this.takePending(id);
        if (entry === null) {
            this.log.system.debug('DLNA sidecar の待機していない id の応答を破棄した');

            return;
        }
        entry.resolve(value);
    }

    /**
     * 応答を待っている呼び出しへエラーを渡す
     * @param id: number
     * @param error: DlnaSidecarError
     */
    private settleError(id: number, error: DlnaSidecarError): void {
        const entry = this.takePending(id);
        if (entry === null) {
            this.log.system.debug('DLNA sidecar の待機していない id のエラー応答を破棄した');

            return;
        }
        entry.reject(error);
    }

    /**
     * sidecar のエラー応答を例外へ変換する (秘密情報を含みうる文言は伏せる)。
     * エラーコード表に無いコードは仕様違反として INTERNAL_ERROR に寄せ、元のコードを data.rawCode へ残す。
     * @param body: DlnaSidecarErrorBody
     * @return DlnaSidecarError
     */
    private toSidecarError(body: DlnaSidecarErrorBody): DlnaSidecarError {
        const message = this.maskText(body.message);
        if (isDlnaSidecarRemoteErrorCode(body.code) === true) {
            return new DlnaSidecarError(body.code, message, body.data);
        }
        const data: DlnaSidecarErrorData = { ...(body.data ?? {}) };
        data.rawCode = body.code.slice(0, 64);

        return new DlnaSidecarError('INTERNAL_ERROR', message, data);
    }

    /**
     * 通知を購読者へ渡す。購読者の例外で読み取りを止めない。
     * @param notification: DlnaSidecarNotification
     */
    private emitNotification(notification: DlnaSidecarNotification): void {
        try {
            this.emit('event', notification);
        } catch (error) {
            this.log.system.error(`DLNA sidecar の通知処理で例外が発生した: ${this.maskText(errorMessage(error))}`);
        }
    }

    /**
     * 再生の終了通知を購読者へ渡す。購読者の例外で読み取りを止めない。
     * @param notification: DlnaSidecarPlaybackNotification
     */
    private emitPlayback(notification: DlnaSidecarPlaybackNotification): void {
        try {
            this.emit('playback', notification);
        } catch (error) {
            this.log.system.error(`DLNA sidecar の再生通知処理で例外が発生した: ${this.maskText(errorMessage(error))}`);
        }
    }

    /**
     * stderr のチャンクを行に分けてログへ出す
     * @param io: ChildIoState
     * @param chunk: Buffer
     */
    private onStderrData(io: ChildIoState, chunk: Buffer): void {
        io.stderrRemainder += io.stderrDecoder.write(chunk);
        let newline = io.stderrRemainder.indexOf('\n');
        while (newline !== -1) {
            const line = io.stderrRemainder.slice(0, newline).replace(/\r$/, '');
            io.stderrRemainder = io.stderrRemainder.slice(newline + 1);
            this.logStderrLine(line);
            newline = io.stderrRemainder.indexOf('\n');
        }
        if (io.stderrRemainder.length > DlnaSidecarClient.STDERR_MAX_LINE_CHARS) {
            this.logStderrLine(io.stderrRemainder);
            io.stderrRemainder = '';
        }
    }

    /**
     * stderr の残りを出す (子プロセス終了時)
     * @param io: ChildIoState
     */
    private flushStderr(io: ChildIoState): void {
        io.stderrRemainder += io.stderrDecoder.end();
        if (io.stderrRemainder.length > 0) {
            this.logStderrLine(io.stderrRemainder);
        }
        io.stderrRemainder = '';
    }

    /**
     * stderr の 1 行をログへ出す。PYDTCPIP_ を含む行は中身を出さず、注入した値は伏せる。
     * @param line: string
     */
    private logStderrLine(line: string): void {
        if (line.length === 0) {
            return;
        }
        if (line.length > DlnaSidecarClient.STDERR_MAX_LINE_CHARS) {
            this.log.system.info(`DLNA sidecar stderr: ${line.length} 文字の長い行を省略した`);

            return;
        }
        const text = line.includes(DlnaSidecarClient.SECRET_MARKER)
            ? `[${DlnaSidecarClient.SECRET_MARKER} を含む行のため伏字]`
            : this.maskText(line);
        this.log.system.info(`DLNA sidecar stderr: ${text}`);
    }

    /**
     * 注入した環境変数の値をログ用の文字列から取り除く
     * @param text: string
     * @return string
     */
    private maskText(text: string): string {
        let masked = text;
        for (const secret of this.secretValues) {
            masked = masked.split(secret).join(DlnaSidecarClient.MASK);
        }

        return masked;
    }

    /**
     * RPC の 1 回分の処理。timeout / Abort の場合 sendCancelOnAbort が true なら cancel を送る。
     * @param method: string
     * @param params: unknown
     * @param option: DlnaSidecarCallOption
     * @param sendCancelOnAbort: boolean
     * @return Promise<unknown>
     */
    private request(
        method: string,
        params: unknown,
        option: DlnaSidecarCallOption,
        sendCancelOnAbort: boolean,
    ): Promise<unknown> {
        const child = this.child;
        if (child === null || this.stopping === true || child.stdin === null) {
            return Promise.reject(
                new DlnaSidecarError(
                    DLNA_SIDECAR_ERROR_CODE.NOT_RUNNING,
                    `DLNA sidecar は起動していません (${method})`,
                ),
            );
        }
        if (option.signal?.aborted === true) {
            return Promise.reject(
                new DlnaSidecarError(
                    DLNA_SIDECAR_ERROR_CODE.CANCELLED,
                    `DLNA sidecar の呼び出しは開始前に取り消されました (${method})`,
                ),
            );
        }

        const id = this.nextId++;
        const line = JSON.stringify({ id, method, params }) + '\n';

        return new Promise<unknown>((resolve, reject) => {
            const entry: PendingCall = { method, resolve, reject, timer: null, detachAbort: null };
            this.pending.set(id, entry);

            if (option.timeoutMs !== undefined && option.timeoutMs > 0) {
                entry.timer = setTimeout(() => {
                    this.abortPending(
                        id,
                        DLNA_SIDECAR_ERROR_CODE.TIMEOUT,
                        `DLNA sidecar の応答がタイムアウトした (${method})`,
                        sendCancelOnAbort,
                    );
                }, option.timeoutMs);
            }

            const signal = option.signal;
            if (signal !== undefined) {
                const onAbort = (): void => {
                    this.abortPending(
                        id,
                        DLNA_SIDECAR_ERROR_CODE.CANCELLED,
                        `DLNA sidecar の呼び出しを取り消した (${method})`,
                        sendCancelOnAbort,
                    );
                };
                signal.addEventListener('abort', onAbort, { once: true });
                entry.detachAbort = () => signal.removeEventListener('abort', onAbort);
            }

            this.enqueueWrite(child, line);
        });
    }

    /**
     * 応答待ちを取り除き、reject する。必要なら cancel RPC を送る。
     * @param id: number
     * @param code: string
     * @param message: string
     * @param sendCancel: boolean
     */
    private abortPending(id: number, code: DlnaSidecarErrorCode, message: string, sendCancel: boolean): void {
        const entry = this.takePending(id);
        if (entry === null) {
            return;
        }
        entry.reject(new DlnaSidecarError(code, message));
        if (sendCancel === true) {
            this.sendCancel(id);
        }
    }

    /**
     * 指定した id の RPC を取り消す cancel を送る (応答は使わない)
     * @param targetId: number
     */
    private sendCancel(targetId: number): void {
        this.request('cancel', { targetId }, { timeoutMs: DlnaSidecarClient.CANCEL_TIMEOUT_MS }, false).catch(
            (error: DlnaSidecarError) => {
                this.log.system.debug(`DLNA sidecar の cancel 応答が得られなかった (${error.code})`);
            },
        );
    }

    /**
     * 待ちの呼び出しを 1 件取り出す (タイマーと Abort の購読を外す)
     * @param id: number
     * @return PendingCall | null
     */
    private takePending(id: number): PendingCall | null {
        const entry = this.pending.get(id);
        if (entry === undefined) {
            return null;
        }
        this.pending.delete(id);
        if (entry.timer !== null) {
            clearTimeout(entry.timer);
        }
        if (entry.detachAbort !== null) {
            entry.detachAbort();
        }

        return entry;
    }

    /**
     * 待ちの呼び出しを全て reject する
     * @param code: string
     * @param message: string
     */
    private rejectAll(code: DlnaSidecarErrorCode, message: string): void {
        for (const id of [...this.pending.keys()]) {
            this.abortPending(id, code, message, false);
        }
    }

    /**
     * 要求の 1 行を stdin へ送る。前の書き込みが終わるまで順番を待つ。
     * stdin.write が false (バッファが満杯) のときは drain を待ち、子プロセスの終了でも待ちを解く。
     * @param child: ChildProcess
     * @param line: string
     */
    private enqueueWrite(child: ChildProcess, line: string): void {
        this.writeChain = this.writeChain.then(() => this.writeLine(child, line));
    }

    /**
     * 1 行を書く。書けなければ drain・終了・エラーのどれかまで待つ。reject はしない。
     * @param child: ChildProcess
     * @param line: string
     * @return Promise<void>
     */
    private writeLine(child: ChildProcess, line: string): Promise<void> {
        return new Promise<void>(resolve => {
            const stdin = child.stdin;
            if (stdin === null || stdin.destroyed === true || child.exitCode !== null || child.signalCode !== null) {
                resolve();

                return;
            }
            if (stdin.write(line) === true) {
                resolve();

                return;
            }
            const done = (): void => {
                stdin.removeListener('drain', done);
                stdin.removeListener('error', done);
                child.removeListener('close', done);
                resolve();
            };
            stdin.once('drain', done);
            stdin.once('error', done);
            child.once('close', done);
        });
    }
}
