import { inject, injectable } from 'inversify';
import * as http from 'http';
import * as path from 'path';
import IConfigFile from '../../IConfigFile';
import IConfiguration from '../../IConfiguration';
import ILoggerModel from '../../ILoggerModel';
import ILogger from '../../ILogger';
import IDlnaLibrary from './IDlnaLibrary';
import IDlnaMediaServerManageModel from './IDlnaMediaServerManageModel';
import DlnaMediaServer from './DlnaMediaServer';
import { createNodeSsdpSocket } from './DlnaSsdpSocketAdapter';
import { defaultDlnaIdentityIo, loadOrCreateDlnaUdn } from './DlnaMediaServerIdentity';
import { DlnaScheduler } from './DlnaSsdpResponder';
import DlnaDtcpSourceModel from './DlnaDtcpSourceModel';
import { ipv4ToInt, DlnaNetworkInterfaceInfo } from './DlnaNetworkAddress';
import * as os from 'os';

/**
 * 公開が有効か。既定は有効で、false を明示したときだけ無効 (一部の項目だけ書いた設定でも有効のまま)
 * @param settings: IConfigFile['dlnaMediaServer']
 * @return boolean
 */
export const isDlnaMediaServerEnabled = (settings: IConfigFile['dlnaMediaServer']): boolean => {
    return settings?.enabled !== false;
};

/**
 * config.dlnaMediaServer に従って DLNA MediaServer を起動・停止する (Service プロセスで動く)
 */
@injectable()
export default class DlnaMediaServerManageModel implements IDlnaMediaServerManageModel {
    private static readonly DEFAULT_PORT = 8200;
    private static readonly DEFAULT_FRIENDLY_NAME = 'EPGStation';
    // 機器 ID の保存先 (data/ 配下。Windows でも path.join で組み立てる)
    private static readonly IDENTITY_PATH = path.join(
        __dirname,
        '..',
        '..',
        '..',
        '..',
        'data',
        'dlnaMediaServer.json',
    );

    // 覚えたライブの表 (番組情報・ロゴなど) の保存先
    private static readonly SI_CACHE_PATH = path.join(__dirname, '..', '..', '..', '..', 'data', 'dlnaSiCache.json');

    private config: IConfiguration;
    private library: IDlnaLibrary;
    private log: ILogger;
    private loggerModel: ILoggerModel;
    private server: DlnaMediaServer | null = null;
    private dtcpSource: DlnaDtcpSourceModel | null = null;

    constructor(
        @inject('IConfiguration') config: IConfiguration,
        @inject('ILoggerModel') logger: ILoggerModel,
        @inject('IDlnaLibrary') library: IDlnaLibrary,
    ) {
        this.config = config;
        this.library = library;
        this.loggerModel = logger;
        this.log = logger.getLogger();
    }

    /**
     * enabled: false でなければ待受を開始する。失敗は例外にせずログへ残す
     * @return Promise<void>
     */
    public async start(): Promise<void> {
        const settings = this.config.getConfig().dlnaMediaServer;
        if (isDlnaMediaServerEnabled(settings) === false) return;
        if (this.server !== null) return;

        try {
            const port = settings?.port ?? DlnaMediaServerManageModel.DEFAULT_PORT;
            if (Number.isInteger(port) === false || port < 1 || port > 65535) {
                this.log.system.error(`dlnaMediaServer.port が不正なため起動しません: ${String(port)}`);
                return;
            }
            const configuredInterface = settings?.interface ?? null;
            if (configuredInterface !== null && ipv4ToInt(configuredInterface) === null) {
                this.log.system.error(`dlnaMediaServer.interface は IPv4 で指定してください: ${configuredInterface}`);
                return;
            }

            const udn = loadOrCreateDlnaUdn(DlnaMediaServerManageModel.IDENTITY_PATH, defaultDlnaIdentityIo);
            const nowMs = Date.now();
            const dtcpSource = new DlnaDtcpSourceModel(this.loggerModel, () => this.config.getConfig());
            await dtcpSource.start();
            this.dtcpSource = dtcpSource;
            const server = new DlnaMediaServer({
                library: this.library,
                dtcpSource,
                trace: settings?.trace === true,
                liveSi: settings?.liveSi !== false,
                liveSiNormalize: settings?.liveSiNormalize !== false,
                liveSiFormat: settings?.liveSiFormat === 'broadcast' ? 'broadcast' : 'sit',
                showUnencrypted: settings?.showUnencrypted === true,
                compatDeclarations: settings?.compatDeclarations === true,
                siCachePath: DlnaMediaServerManageModel.SI_CACHE_PATH,
                createHttpServer: () => http.createServer(),
                createSsdpSocket: createNodeSsdpSocket,
                listInterfaces: listIpv4Interfaces,
                scheduler: DEFAULT_SCHEDULER,
                random: Math.random,
                nowMs: () => Date.now(),
                systemUpdateId: Math.floor(nowMs / 1000) % 0x7fffffff,
                bootId: Math.floor(nowMs / 1000) % 0x7fffffff,
                log: (level, message) => this.log.system[level](message),
            });
            this.server = server;
            const listening = await server.start({
                port,
                friendlyName: settings?.friendlyName || DlnaMediaServerManageModel.DEFAULT_FRIENDLY_NAME,
                interface: configuredInterface,
                udn,
            });
            if (listening === 0) {
                this.server = null;
                return;
            }
            this.log.system.info(`DLNA MediaServer started on ${listening} address(es)`);
            await this.preloadDtcpContents(dtcpSource);
        } catch (err: unknown) {
            this.log.system.error('DLNA MediaServer の起動に失敗しました');
            this.log.system.error(err);
        }
    }

    /**
     * DTCP-IP 配信の対象 (全録画) を sidecar へ登録する。テレビは前回の一覧を覚えていて Browse し直さないことがあり、
     * 再起動後に登録が空だと再生できないため。失敗しても通常の配信には影響させない
     */
    private async preloadDtcpContents(dtcpSource: DlnaDtcpSourceModel): Promise<void> {
        if (dtcpSource.getProtocolInfo() === null) return;
        try {
            const pageSize = 500;
            for (let offset = 0; ; offset += pageSize) {
                const items = await this.library.findItemPage({}, offset, pageSize);
                for (const item of items) dtcpSource.track(String(item.videoFileId), item.filePath);
                await dtcpSource.flush();
                if (items.length < pageSize) break;
            }
        } catch (err: unknown) {
            this.log.system.error('DTCP-IP 配信対象の事前登録に失敗しました');
        }
    }

    /**
     * 待受を閉じる。未開始なら何もしない
     * @return Promise<void>
     */
    public getActivity(): { live: number; recorded: number } {
        return this.server?.getActivity() ?? { live: 0, recorded: 0 };
    }

    public async stop(): Promise<void> {
        const server = this.server;
        if (server === null) return;
        this.server = null;
        try {
            await server.stop();
        } catch (err: unknown) {
            this.log.system.error('DLNA MediaServer の停止中にエラーが発生しました');
            this.log.system.error(err);
        }
        const dtcpSource = this.dtcpSource;
        this.dtcpSource = null;
        try {
            await dtcpSource?.stop();
        } catch (err: unknown) {
            this.log.system.error('DTCP-IP 送出の停止中にエラーが発生しました');
        }
    }
}

const DEFAULT_SCHEDULER: DlnaScheduler = {
    setTimeout: (callback, ms) => setTimeout(callback, ms),
    clearTimeout: handle => clearTimeout(handle as NodeJS.Timeout),
    setInterval: (callback, ms) => setInterval(callback, ms),
    clearInterval: handle => clearInterval(handle as NodeJS.Timeout),
};

/**
 * os.networkInterfaces() を平坦な IPv4 一覧へ変換する
 * @return DlnaNetworkInterfaceInfo[]
 */
const listIpv4Interfaces = (): DlnaNetworkInterfaceInfo[] => {
    const result: DlnaNetworkInterfaceInfo[] = [];
    for (const [name, entries] of Object.entries(os.networkInterfaces())) {
        for (const entry of entries ?? []) {
            result.push({
                name,
                address: entry.address,
                netmask: entry.netmask,
                family: entry.family,
                internal: entry.internal,
            });
        }
    }
    return result;
};
