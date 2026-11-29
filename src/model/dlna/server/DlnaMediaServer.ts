import * as http from 'http';
import DlnaContentDirectory from './DlnaContentDirectory';
import { createDlnaHttpHandler } from './DlnaHttpHandler';
import DlnaMediaStreamer from './DlnaMediaStreamer';
import DlnaSoapController from './DlnaSoapController';
import DlnaStreamLimiter from './DlnaStreamLimiter';
import IDlnaLibrary from './IDlnaLibrary';
import {
    DLNA_ANY_ADDRESS,
    DlnaNetworkInterfaceInfo,
    DlnaServedAddress,
    selectServedAddresses,
} from './DlnaNetworkAddress';
import DlnaSsdpResponder, { DlnaScheduler, DlnaSsdpSocket } from './DlnaSsdpResponder';

export interface DlnaMediaServerSettings {
    port: number;
    friendlyName: string;
    interface: string | null;
    udn: string;
}

export interface DlnaMediaServerDependencies {
    library: IDlnaLibrary;
    createHttpServer: () => http.Server;
    createSsdpSocket: () => DlnaSsdpSocket;
    listInterfaces: () => DlnaNetworkInterfaceInfo[];
    scheduler: DlnaScheduler;
    random: () => number;
    nowMs: () => number;
    // ContentDirectory の SystemUpdateID (起動時に決める。更新通知は行わない)
    systemUpdateId: number;
    // BOOTID.UPNP.ORG (起動ごとに変える)
    bootId: number;
    log: (level: 'info' | 'warn' | 'error', message: string) => void;
}

const MAX_CONCURRENT_STREAMS = 8;

/**
 * DLNA MediaServer 本体。待受ごとに専用の HTTP サーバを 1 つずつ立て、SSDP で告知する。
 * 待受に失敗しても例外を投げず、ログを残して動く分だけで続ける
 */
export default class DlnaMediaServer {
    private readonly deps: DlnaMediaServerDependencies;
    private listeners: Array<{ address: string; server: http.Server }> = [];
    private ssdp: DlnaSsdpResponder | null = null;
    private started = false;

    /**
     * @param deps: DlnaMediaServerDependencies
     */
    constructor(deps: DlnaMediaServerDependencies) {
        this.deps = deps;
    }

    /**
     * 待ち受けを開始する。指定の IPv4 (または非ループバックのプライベート IPv4 すべて) へ HTTP を立て、SSDP を開始する
     * @param settings: DlnaMediaServerSettings
     * @return Promise<number> 実際に待受に成功した IPv4 の数
     */
    public async start(settings: DlnaMediaServerSettings): Promise<number> {
        if (this.started) return this.listeners.length;
        this.started = true;

        const served = selectServedAddresses(this.deps.listInterfaces(), settings.interface);
        const isAny = settings.interface === DLNA_ANY_ADDRESS;
        if (served.length === 0 && isAny === false) {
            this.deps.log('error', 'DLNA MediaServer: 待受できる LAN 側 IPv4 アドレスがありません');
            return 0;
        }

        const soap = new DlnaSoapController(new DlnaContentDirectory(this.deps.library), this.deps.systemUpdateId);
        const streamer = new DlnaMediaStreamer({
            library: this.deps.library,
            limiter: new DlnaStreamLimiter(MAX_CONCURRENT_STREAMS),
        });

        const listening: DlnaServedAddress[] = [];
        let actualPort: number | null = null;
        // 0.0.0.0 は 1 本で待ち受け、告知には LAN 側のアドレスを使う
        const targets = isAny ? [{ address: DLNA_ANY_ADDRESS, netmask: null }] : served;
        for (const item of targets) {
            const listener = await this.listenOn(item.address, settings.port, settings, soap, streamer);
            if (listener === null) continue;
            this.listeners.push({ address: item.address, server: listener.server });
            listening.push(item);
            if (actualPort === null) actualPort = listener.port;
        }

        if (listening.length === 0 || actualPort === null) {
            this.deps.log('error', 'DLNA MediaServer: HTTP の待受に成功しなかったため SSDP を開始しません');
            return 0;
        }

        const ssdp = new DlnaSsdpResponder({
            createSocket: this.deps.createSsdpSocket,
            httpPort: actualPort,
            udn: settings.udn,
            bootId: this.deps.bootId,
            nowMs: this.deps.nowMs,
            random: this.deps.random,
            scheduler: this.deps.scheduler,
            log: this.deps.log,
        });
        this.ssdp = ssdp;
        const ok = await ssdp.start(isAny ? served : listening);
        if (ok === false) {
            this.deps.log('error', 'DLNA MediaServer: SSDP の待受に失敗しました (HTTP のみ動作します)');
        }
        return listening.length;
    }

    /**
     * byebye を告知し、SSDP と全 HTTP サーバ (接続を含む) を閉じる。何度呼んでも安全
     * @return Promise<void>
     */
    public async stop(): Promise<void> {
        if (this.ssdp !== null) {
            const ssdp = this.ssdp;
            this.ssdp = null;
            // SSDP の後始末に失敗しても HTTP の待受は必ず閉じる
            await ssdp.stop().catch(err => this.deps.log('warn', `DLNA MediaServer: SSDP stop failed: ${err}`));
        }
        const listeners = this.listeners;
        this.listeners = [];
        await Promise.all(listeners.map(item => closeServer(item.server)));
        this.started = false;
    }

    /**
     * 1 つのアドレスで待ち受ける。失敗は error ログにして null を返す
     * @return Promise<{ server: http.Server; port: number } | null>
     */
    private listenOn(
        address: string,
        port: number,
        settings: DlnaMediaServerSettings,
        soap: DlnaSoapController,
        streamer: DlnaMediaStreamer,
    ): Promise<{ server: http.Server; port: number } | null> {
        return new Promise(resolve => {
            const server = this.deps.createHttpServer();
            server.once('error', err => {
                this.deps.log('error', `DLNA MediaServer: ${address}:${port} で待受できません (${err.message})`);
                server.close(() => undefined);
                resolve(null);
            });
            server.listen(port, address, () => {
                server.removeAllListeners('error');
                server.on('error', err => this.deps.log('error', `DLNA MediaServer HTTP error: ${err.message}`));
                const addressInfo = server.address();
                const actualPort = typeof addressInfo === 'object' && addressInfo !== null ? addressInfo.port : port;
                // 待受の IP:port と一致しない Host は 403 (DNS rebinding 対策)
                server.on(
                    'request',
                    createDlnaHttpHandler({
                        host: `${address}:${actualPort}`,
                        allowAnyIpv4Host: address === DLNA_ANY_ADDRESS,
                        udn: settings.udn,
                        friendlyName: settings.friendlyName,
                        soap,
                        streamer,
                    }),
                );
                this.deps.log('info', `DLNA MediaServer listening on ${address}:${actualPort}`);
                resolve({ server, port: actualPort });
            });
        });
    }
}

/**
 * HTTP サーバを閉じ、残っている接続も切る (閉じ終わるまで待つ)
 * @param server: http.Server
 * @return Promise<void>
 */
const closeServer = (server: http.Server): Promise<void> => {
    return new Promise(resolve => {
        server.close(() => resolve());
        server.closeAllConnections();
    });
};
