import { DlnaServedAddress, pickLocationAddress } from './DlnaNetworkAddress';
import DlnaSsdpRateLimiter from './DlnaSsdpRateLimiter';
import {
    buildSsdpAnnouncements,
    buildSsdpNotify,
    buildSsdpSearchResponse,
    parseSsdpSearch,
    selectSsdpResponses,
    SSDP_MAX_DATAGRAM_BYTES,
    SSDP_MULTICAST_ADDRESS,
    SSDP_PORT,
    SsdpAnnouncement,
} from './DlnaSsdpMessage';
import { DLNA_DESCRIPTION_PATH } from './DlnaDescriptionXml';

/**
 * UDP ソケットの最小の口。Node の dgram をそのまま使わず、テストでは偽物を差し込めるようにする
 */
export interface DlnaSsdpSocket {
    /** 受信 (文字列へ変換済み) */
    onMessage(listener: (text: string, sender: { address: string; port: number }) => void): void;
    /** bind 失敗を含むエラー */
    onError(listener: (err: Error) => void): void;
    /** 1900 番を待ち受ける。成功時 onListening、失敗時は onError が呼ばれる */
    bind(port: number, onListening: () => void): void;
    addMembership(group: string, address: string): void;
    setMulticastTtl(ttl: number): void;
    setMulticastInterface(address: string): void;
    send(text: string, port: number, address: string, onDone: (err: Error | null) => void): void;
    close(onClosed: () => void): void;
}

/** 時刻と遅延の差し替え口 (テストで決定的に動かすため) */
export interface DlnaScheduler {
    setTimeout(callback: () => void, ms: number): unknown;
    clearTimeout(handle: unknown): void;
    setInterval(callback: () => void, ms: number): unknown;
    clearInterval(handle: unknown): void;
}

export interface DlnaSsdpResponderOptions {
    createSocket: () => DlnaSsdpSocket;
    // HTTP の待受ポート (LOCATION に入れる)
    httpPort: number;
    udn: string;
    bootId: number;
    nowMs: () => number;
    random: () => number;
    scheduler: DlnaScheduler;
    log: (level: 'info' | 'warn' | 'error', message: string) => void;
}

// 15 分ごとに alive を再送する (CACHE-CONTROL の max-age 1800 の半分)
const ALIVE_INTERVAL_MS = 15 * 60 * 1000;

/**
 * SSDP (UDP 1900) の告知と M-SEARCH への応答。
 * 待受に失敗しても例外を投げず、ログを残して停止状態のままにする
 */
export default class DlnaSsdpResponder {
    private readonly options: DlnaSsdpResponderOptions;
    private readonly announcements: SsdpAnnouncement[];
    private readonly limiter = new DlnaSsdpRateLimiter();
    private socket: DlnaSsdpSocket | null = null;
    private served: DlnaServedAddress[] = [];
    private running = false;
    private aliveTimer: unknown = null;
    private pendingReplies = new Set<unknown>();

    /**
     * @param options: DlnaSsdpResponderOptions
     */
    constructor(options: DlnaSsdpResponderOptions) {
        this.options = options;
        this.announcements = buildSsdpAnnouncements(options.udn);
    }

    /**
     * 待ち受けを開始し、alive を告知する。bind に成功したら true
     * @param served: DlnaServedAddress[] HTTP を待ち受けているアドレス (LOCATION の候補)
     * @return Promise<boolean>
     */
    public start(served: DlnaServedAddress[]): Promise<boolean> {
        if (this.socket !== null) return Promise.resolve(this.running);
        this.served = served;
        const socket = this.options.createSocket();
        this.socket = socket;

        return new Promise<boolean>(resolve => {
            let settled = false;
            socket.onError(err => {
                this.options.log('error', `SSDP socket error: ${err.message}`);
                if (this.running === false && settled === false) {
                    settled = true;
                    this.closeSocketQuietly();
                    resolve(false);
                }
            });
            socket.onMessage((text, sender) => this.onMessage(text, sender));

            socket.bind(SSDP_PORT, () => {
                if (settled) return;
                settled = true;
                this.running = true;
                try {
                    socket.setMulticastTtl(1);
                } catch (err: unknown) {
                    this.options.log('warn', `SSDP TTL failed: ${String(err)}`);
                    this.running = false;
                    this.closeSocketQuietly();
                    resolve(false);
                    return;
                }
                for (const item of served) {
                    try {
                        socket.addMembership(SSDP_MULTICAST_ADDRESS, item.address);
                    } catch (err: unknown) {
                        this.options.log('warn', `SSDP membership failed on ${item.address}: ${String(err)}`);
                        this.running = false;
                        this.closeSocketQuietly();
                        resolve(false);
                        return;
                    }
                }
                this.options.log(
                    'info',
                    `SSDP listening on ${SSDP_PORT} for ${served.map(item => item.address).join(', ')}`,
                );
                this.aliveTimer = this.options.scheduler.setInterval(
                    () => void this.notify('ssdp:alive'),
                    ALIVE_INTERVAL_MS,
                );
                // 起動時の alive を送り終えてから成功を返す
                this.notify('ssdp:alive').then(() => resolve(true));
            });
        });
    }

    /**
     * byebye を告知して待受を閉じ、保留中の応答とタイマーを解除する
     * @return Promise<void>
     */
    public async stop(): Promise<void> {
        if (this.socket === null) return;
        const wasRunning = this.running;
        this.running = false;
        if (this.aliveTimer !== null) {
            this.options.scheduler.clearInterval(this.aliveTimer);
            this.aliveTimer = null;
        }
        for (const handle of this.pendingReplies) this.options.scheduler.clearTimeout(handle);
        this.pendingReplies.clear();

        if (wasRunning) {
            await this.notify('ssdp:byebye');
        }
        this.closeSocketQuietly();
    }

    /**
     * ソケットを閉じる (閉じ終わるまで待つ)
     */
    private closeSocketQuietly(): void {
        const socket = this.socket;
        this.socket = null;
        if (socket === null) return;
        try {
            socket.close(() => undefined);
        } catch (err: unknown) {
            this.options.log('warn', `SSDP socket close failed: ${String(err)}`);
        }
    }

    /**
     * 受信した datagram を処理する。M-SEARCH にだけ応答する (自分の NOTIFY も届くが無視する)
     * @param text: string
     * @param sender: { address, port }
     */
    private onMessage(text: string, sender: { address: string; port: number }): void {
        if (this.running === false) return;
        if (text.length > SSDP_MAX_DATAGRAM_BYTES) return;
        const search = parseSsdpSearch(text);
        if (search === null) return;

        const targets = selectSsdpResponses(search.st, this.announcements);
        if (targets.length === 0) return;

        // 送信元と同じサブネットに属する自分のアドレスだけを LOCATION に使う。無ければ応答しない
        const location = pickLocationAddress(sender.address, this.served);
        if (location === null) return;
        const url = `http://${location}:${this.options.httpPort}${DLNA_DESCRIPTION_PATH}`;

        for (const target of targets) {
            if (this.limiter.tryAcquire(sender.address, this.options.nowMs()) === false) break;
            const delayMs = Math.floor(this.options.random() * search.mxSec * 1000);
            const handle = this.options.scheduler.setTimeout(() => {
                this.pendingReplies.delete(handle);
                if (this.running === false || this.socket === null) return;
                const message = buildSsdpSearchResponse(
                    target,
                    url,
                    this.options.bootId,
                    new Date(this.options.nowMs()),
                );
                this.sendSafely(this.socket, message, sender.port, sender.address, 'reply', () => undefined);
            }, delayMs);
            this.pendingReplies.add(handle);
        }
    }

    /**
     * 送信する。dgram は閉じた後や経路が無いときに同期例外を投げることがあるため、必ずここを通す
     * @param socket: DlnaSsdpSocket
     * @param text: string
     * @param port: number
     * @param address: string
     * @param label: string ログ用の種別
     * @param onDone: 成否にかかわらず 1 回呼ぶ
     */
    private sendSafely(
        socket: DlnaSsdpSocket,
        text: string,
        port: number,
        address: string,
        label: string,
        onDone: () => void,
    ): void {
        try {
            socket.send(text, port, address, err => {
                if (err !== null) this.options.log('warn', `SSDP ${label} failed: ${err.message}`);
                onDone();
            });
        } catch (err: unknown) {
            this.options.log('warn', `SSDP ${label} failed: ${String(err)}`);
            onDone();
        }
    }

    /**
     * alive / byebye を全アドレスから全種類分送る。インターフェースごとに送信元を切り替え、LOCATION もその IP にする
     * @param nts: 'ssdp:alive' | 'ssdp:byebye'
     * @return Promise<void>
     */
    private async notify(nts: 'ssdp:alive' | 'ssdp:byebye'): Promise<void> {
        const socket = this.socket;
        if (socket === null) return;
        for (const item of this.served) {
            try {
                socket.setMulticastInterface(item.address);
            } catch (err: unknown) {
                this.options.log('warn', `SSDP multicast interface ${item.address} failed: ${String(err)}`);
                continue;
            }
            const location = `http://${item.address}:${this.options.httpPort}${DLNA_DESCRIPTION_PATH}`;
            for (const announcement of this.announcements) {
                const text = buildSsdpNotify(
                    announcement,
                    nts,
                    nts === 'ssdp:alive' ? location : null,
                    this.options.bootId,
                );
                await new Promise<void>(resolve => {
                    this.sendSafely(socket, text, SSDP_PORT, SSDP_MULTICAST_ADDRESS, nts, resolve);
                });
            }
        }
    }
}
