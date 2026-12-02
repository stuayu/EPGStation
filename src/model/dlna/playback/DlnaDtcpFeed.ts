import * as crypto from 'node:crypto';
import * as http from 'node:http';
import * as net from 'node:net';
import { inject, injectable } from 'inversify';
import ILoggerModel from '../../ILoggerModel';
import IIPCClient from '../../ipc/IIPCClient';
import IDlnaDtcpFeed, { DlnaDtcpFeedTarget } from './IDlnaDtcpFeed';

/** 受け口の接続で受け取るトークンの長さ (16 進の文字数。バイト数と一致する) */
const TOKEN_LENGTH = 64;

/**
 * DTCP-IP 再生の受け口 (Service 側)。
 * 127.0.0.1 の空きポートを 1 つだけ開き、sidecar からの 1 回の接続を受けてデータを応答へ流す。
 * 接続先は loopback に限り、トークンが一致した接続だけを使う。利用者が切断したら再生を止める。
 */
@injectable()
export default class DlnaDtcpFeed implements IDlnaDtcpFeed {
    /** sidecar が接続してトークンを送るまでの上限 (ミリ秒) */
    public static readonly TOKEN_TIMEOUT_MS = 5000;
    /** データが来ないまま止まってよい時間 (ミリ秒)。視聴側が読まないための停止は含めない */
    public static readonly IDLE_TIMEOUT_MS = 30000;

    constructor(
        @inject('IIPCClient') private readonly ipc: IIPCClient,
        @inject('ILoggerModel') private readonly logger: ILoggerModel | null = null,
    ) {}

    /**
     * 開始に失敗した理由を Service のログへ残す。ID・URL・機器の文言は含めず、固定の理由だけを出す。
     * @param reason 固定の理由
     * @param status 利用者へ返す HTTP ステータス
     */
    private logFailure(reason: string, status: number): void {
        this.logger?.getLogger().system.warn(`DLNA の DTCP 再生を開始できなかった (${reason}, HTTP ${status})`);
    }

    /**
     * 再生を開始して応答へ流す。
     * @param req 利用者の要求
     * @param res 利用者への応答
     * @param target 対象の録画
     */
    public async serve(req: http.IncomingMessage, res: http.ServerResponse, target: DlnaDtcpFeedTarget): Promise<void> {
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Accept-Ranges', 'none');
        res.setHeader('Content-Type', DlnaDtcpFeed.toContentType(target.mimeType));
        if (req.method === 'HEAD') {
            res.statusCode = 200;
            res.end();
            return;
        }

        const playbackId = crypto.randomUUID();
        const token = crypto.randomBytes(TOKEN_LENGTH / 2).toString('hex');
        const server = net.createServer();
        let accepted: net.Socket | null = null;
        const closeServer = (): void => {
            if (server.listening) server.close();
        };
        // 受け口は 1 回だけ使う。接続を受けたら閉じ、以後の接続は受けない
        server.on('connection', socket => {
            if (accepted !== null) {
                socket.destroy();
                return;
            }
            accepted = socket;
            closeServer();
        });
        await new Promise<void>((resolve, reject) => {
            server.once('error', reject);
            server.listen(0, '127.0.0.1', () => resolve());
        });
        const address = server.address();
        if (address === null || typeof address === 'string') {
            server.close();
            this.logFailure('FEED_LISTEN_FAILED', 502);
            this.fail(res, 502);
            return;
        }

        // 利用者が途中で切ったら、受け口・sidecar・復号を止める
        let finished = false;
        const onClientClosed = (): void => {
            if (finished) return;
            finished = true;
            closeServer();
            accepted?.destroy();
            void this.stop(playbackId);
        };
        res.once('close', onClientClosed);

        try {
            await this.ipc.dlna.startDtcpPlayback({
                playbackId,
                deviceId: target.deviceId,
                itemId: target.itemId,
                resourceIndex: target.resourceIndex,
                feedPort: address.port,
                feedToken: token,
                timeRange: target.timeRange ?? null,
            });
        } catch (error) {
            closeServer();
            res.off('close', onClientClosed);
            finished = true;
            const status = DlnaDtcpFeed.statusOf(error);
            this.logFailure(DlnaDtcpFeed.reasonOf(error), status);
            this.fail(res, status);
            return;
        }

        // sidecar は start の応答の前に接続しているため、接続が無ければ異常
        if (accepted === null) {
            await new Promise<void>(resolve => {
                const timer = setTimeout(() => resolve(), DlnaDtcpFeed.TOKEN_TIMEOUT_MS);
                server.once('connection', () => {
                    clearTimeout(timer);
                    resolve();
                });
            });
        }
        closeServer();
        const socket = accepted as net.Socket | null;
        if (finished) {
            // 待機中に利用者が切断した
            socket?.destroy();
            return;
        }
        if (socket === null) {
            finished = true;
            res.off('close', onClientClosed);
            void this.stop(playbackId);
            this.logFailure('FEED_NOT_CONNECTED', 502);
            this.fail(res, 502);
            return;
        }
        this.pipeFrom(socket, res, token, () => {
            if (finished) return;
            finished = true;
            res.off('close', onClientClosed);
            void this.stop(playbackId);
        });
    }

    /**
     * 受け口の接続を読み、トークン確認の後で応答へ流す。ヘッダーは最初の復号データが来てから送る。
     * @param socket sidecar の接続
     * @param res 利用者への応答
     * @param token 期待するトークン
     * @param onDone 終了時 (正常・異常を問わず 1 回)
     */
    private pipeFrom(socket: net.Socket, res: http.ServerResponse, token: string, onDone: () => void): void {
        let head = Buffer.alloc(0);
        let verified = false;
        let headersSent = false;
        let done = false;
        let timer: NodeJS.Timeout | undefined;
        const clearTimer = (): void => {
            if (timer !== undefined) clearTimeout(timer);
            timer = undefined;
        };
        const armTimer = (ms: number): void => {
            clearTimer();
            timer = setTimeout(() => socket.destroy(new Error('idle')), ms);
        };
        const finish = (abort: boolean): void => {
            if (done) return;
            done = true;
            clearTimer();
            if (abort) socket.destroy();
            if (!headersSent) {
                // 復号データが 1 バイトも来ないまま終わった (トークン不一致・無通信・機器側の切断)
                this.logFailure(verified ? 'NO_DATA' : abort ? 'FEED_REJECTED' : 'FEED_CLOSED_EARLY', 502);
                this.fail(res, 502);
            }
            else if (!res.destroyed) res.end();
            onDone();
        };
        const onDrain = (): void => {
            socket.resume();
            armTimer(DlnaDtcpFeed.IDLE_TIMEOUT_MS);
        };
        armTimer(DlnaDtcpFeed.TOKEN_TIMEOUT_MS);
        socket.on('data', (chunk: Buffer) => {
            armTimer(DlnaDtcpFeed.IDLE_TIMEOUT_MS);
            let payload = chunk;
            if (!verified) {
                head = Buffer.concat([head, chunk]);
                if (head.length < TOKEN_LENGTH) return;
                const received = head.subarray(0, TOKEN_LENGTH).toString('latin1');
                if (!crypto.timingSafeEqual(Buffer.from(received, 'latin1'), Buffer.from(token, 'latin1'))) {
                    finish(true);
                    return;
                }
                verified = true;
                payload = head.subarray(TOKEN_LENGTH);
                head = Buffer.alloc(0);
                if (payload.length === 0) return;
            }
            if (!headersSent) {
                res.statusCode = 200;
                headersSent = true;
            }
            if (res.write(payload) === false) {
                // 視聴側が読むまで受信を止める。止めている間は無通信のタイムアウトを数えない
                clearTimer();
                socket.pause();
                res.once('drain', onDrain);
            }
        });
        socket.on('end', () => finish(false));
        socket.on('close', () => finish(false));
        socket.on('error', () => finish(true));
    }

    /**
     * 再生を止める。失敗は利用者へ返さない (既に終わっている場合もある)。
     * @param playbackId 再生 ID
     */
    private async stop(playbackId: string): Promise<void> {
        try {
            await this.ipc.dlna.stopDtcpPlayback(playbackId);
        } catch {
            // 既に終わっていれば失敗する。結果は再生の通知で管理する
        }
    }

    /**
     * 応答を失敗で終える (ヘッダーを送る前に限る)
     * @param res 応答
     * @param status HTTP ステータス
     */
    private fail(res: http.ServerResponse, status: number): void {
        if (res.headersSent || res.destroyed) {
            if (!res.destroyed) res.destroy();
            return;
        }
        res.statusCode = status;
        res.end();
    }

    /**
     * IPC の失敗を、ログへ残してよい固定の理由へ対応させる。未知の文言は出さない。
     * @param error 例外
     * @return string
     */
    private static reasonOf(error: unknown): string {
        const message = error instanceof Error ? error.message : '';
        const known = ['DlnaPlaybackBusy', 'DlnaPlaybackDuplicate', 'DlnaDisabled', 'DlnaPlaybackUnavailable'];
        if (known.includes(message)) return message;
        return /timeout/i.test(message) ? 'IPC_TIMEOUT' : 'IPC_ERROR';
    }

    /**
     * IPC の失敗を HTTP ステータスへ対応させる。文言は利用者へ返さない。
     * @param error 例外
     * @return number
     */
    private static statusOf(error: unknown): number {
        const message = error instanceof Error ? error.message : '';
        if (message === 'DlnaPlaybackBusy') return 503;
        if (message === 'DlnaPlaybackDuplicate') return 409;
        if (message === 'DlnaDisabled' || message === 'DlnaPlaybackUnavailable') return 409;
        return 502;
    }

    /**
     * 応答の Content-Type。機器の MIME 型が video/* のときだけ使い、それ以外は汎用の型にする。
     * @param mimeType 機器の MIME 型
     * @return string
     */
    private static toContentType(mimeType: string | null): string {
        if (mimeType !== null && /^video\/[a-z0-9.+-]+$/i.test(mimeType)) return mimeType;
        return 'application/octet-stream';
    }
}
