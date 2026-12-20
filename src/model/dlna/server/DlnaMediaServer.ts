import * as http from 'http';
import DlnaContentDirectory from './DlnaContentDirectory';
import { createDlnaHttpHandler } from './DlnaHttpHandler';
import DlnaMediaStreamer from './DlnaMediaStreamer';
import DlnaSoapController from './DlnaSoapController';
import DlnaStreamLimiter from './DlnaStreamLimiter';
import IDlnaLibrary from './IDlnaLibrary';
import IDlnaDtcpSource from './IDlnaDtcpSource';
import { DlnaNetworkInterfaceInfo, DlnaServedAddress, selectServedAddresses } from './DlnaNetworkAddress';
import DlnaSsdpResponder, { DlnaScheduler, DlnaSsdpSocket } from './DlnaSsdpResponder';

export interface DlnaMediaServerSettings {
    port: number;
    friendlyName: string;
    interface: string | null;
    udn: string;
}

export interface DlnaMediaServerDependencies {
    library: IDlnaLibrary;
    /** DTCP-IP 保護配信 (任意。準備ができているときだけ録画に暗号化 res を足す) */
    dtcpSource?: IDlnaDtcpSource;
    /** 診断用: 要求の詳細をログへ出す */
    trace?: boolean;
    /** ライブの TS へ表 (番組情報・ロゴなど) を差し込むか。既定 true */
    liveSi?: boolean;
    /** DTCP-IP が使えるときにも、暗号化なしの res を一覧へ出すか。既定 false */
    showUnencrypted?: boolean;
    /** ライブの TS から覚えた表 (番組情報・ロゴなど) の保存先。省略時は保存しない */
    siCachePath?: string;
    /** 配信する SI を 1 サービスだけの TS の形に整えるか。既定 true */
    liveSiNormalize?: boolean;
    /** 配信する SI の形 (sit: Panasonic と同じ部分 TS、broadcast: 放送波の SI)。既定 sit */
    liveSiFormat?: 'sit' | 'broadcast';
    /** 機器記述へ DMS-1.50 / JLabs SERVER-1.0 の宣言を足す (REGZA の互換確認用)。既定 false */
    compatDeclarations?: boolean;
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
    private readonly sharedSlots = new DlnaStreamLimiter(MAX_CONCURRENT_STREAMS);
    private streamer: DlnaMediaStreamer | null = null;

    public getActivity(): { live: number; recorded: number } {
        const live = this.streamer?.live.getActiveCount() ?? 0;
        return { live, recorded: Math.max(0, this.sharedSlots.getActiveCount() - live) };
    }

    /**
     * @param deps: DlnaMediaServerDependencies
     */
    constructor(deps: DlnaMediaServerDependencies) {
        this.deps = deps;
    }

    /**
     * 待ち受けを開始する。指定の IPv4 (または一意に選択できる宅内 IPv4) へ HTTP を立て、SSDP を開始する
     * @param settings: DlnaMediaServerSettings
     * @return Promise<number> 実際に待受に成功した IPv4 の数
     */
    public async start(settings: DlnaMediaServerSettings): Promise<number> {
        if (this.started) return this.listeners.length;
        this.started = true;

        const served = selectServedAddresses(this.deps.listInterfaces(), settings.interface);
        if (served.length !== 1) {
            this.deps.log(
                'error',
                'DLNA MediaServer: 宅内 IPv4 を一意に選択できません。dlnaMediaServer.interface に実在する LAN 側 IPv4 を設定してください',
            );
            return 0;
        }

        const directory = new DlnaContentDirectory(
            this.deps.library,
            this.deps.dtcpSource,
            this.deps.trace === true,
            this.deps.showUnencrypted === true,
        );
        const soap = new DlnaSoapController(directory, this.deps.systemUpdateId, this.deps.dtcpSource);
        const streamer = new DlnaMediaStreamer({
            library: this.deps.library,
            limiter: this.sharedSlots,
            liveSi: this.deps.liveSi,
            siCachePath: this.deps.siCachePath,
            liveSiNormalize: this.deps.liveSiNormalize,
            liveSiFormat: this.deps.liveSiFormat,
        });

        this.streamer = streamer;
        const listening: DlnaServedAddress[] = [];
        let actualPort: number | null = null;
        for (const item of served) {
            const listener = await this.listenOn(item, settings.port, settings, soap, streamer);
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
        const ok = await ssdp.start(listening);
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
        item: DlnaServedAddress,
        port: number,
        settings: DlnaMediaServerSettings,
        soap: DlnaSoapController,
        streamer: DlnaMediaStreamer,
    ): Promise<{ server: http.Server; port: number } | null> {
        const { address } = item;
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
                        servedAddress: item,
                        udn: settings.udn,
                        friendlyName: settings.friendlyName,
                        soap,
                        streamer,
                        compatDeclarations: this.deps.compatDeclarations === true,
                        trace:
                            this.deps.trace === true ? (message: string) => this.deps.log('info', message) : undefined,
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
