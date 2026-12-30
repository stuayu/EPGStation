import * as path from 'path';
import ILogger from '../../ILogger';
import ILoggerModel from '../../ILoggerModel';
import IConfigFile from '../../IConfigFile';
import { DlnaConfig, resolveDlnaConfig } from '../DlnaConfig';
import DlnaSidecarClient from '../sidecar/DlnaSidecarClient';
import { DlnaSidecarError } from '../sidecar/DlnaSidecarProtocol';
import IDlnaSidecarClient from '../sidecar/IDlnaSidecarClient';
import IDlnaDtcpSource from './IDlnaDtcpSource';
import { ipv4ToInt } from './DlnaNetworkAddress';

// 認証済みの鍵 (KX) の保存先。テレビは KX を覚えていて、再起動後も認証をやり直さずに再生するため、引き継ぐ
const STATE_FILE = path.join(__dirname, '..', '..', '..', '..', 'data', 'dtcpSourceState.json');
const START_TIMEOUT_MS = 15000;
const REGISTER_TIMEOUT_MS = 10000;
const MAX_BATCH = 1000;

type DtcpContentItem = { contentId: string } & ({ path: string } | { liveUrl: string } | { mediaUrl: string });

/**
 * DTCP-IP 保護配信 (Source)。Service プロセスで専用の Python sidecar を立て、AKE 受付と暗号化 HTTP 配信を任せる。
 * 認証情報 (証明書・秘密鍵) は EPGStation の環境変数 DTCP_SOURCE_CERTIFICATE / DTCP_SOURCE_PRIVATE_KEY から sidecar へ渡るだけで、
 * 設定ファイル・ログ・コードには現れない。未設定・起動失敗のときは何も広告せず、通常の DLNA 配信だけを続ける。
 */
export default class DlnaDtcpSourceModel implements IDlnaDtcpSource {
    private readonly log: ILogger;
    private readonly sidecar: IDlnaSidecarClient;
    private settings: NonNullable<NonNullable<IConfigFile['dlnaMediaServer']>['dtcpSource']> | null = null;
    private interfaceAddress = '';
    private protocolInfo: string | null = null;
    private httpPort = 0;
    private pending = new Map<string, { path: string } | { liveUrl: string } | { mediaUrl: string }>();
    private chain: Promise<void> = Promise.resolve();

    constructor(
        logger: ILoggerModel,
        private readonly config: () => IConfigFile,
        sidecar?: IDlnaSidecarClient,
    ) {
        this.log = logger.getLogger();
        this.sidecar = sidecar ?? new DlnaSidecarClient(logger);
    }

    /** 設定が有効なら sidecar を起動して DTCP-IP Source を開始する。失敗は例外にせずログへ残す */
    public async start(): Promise<void> {
        const configFile = this.config();
        const settings = configFile.dlnaMediaServer?.dtcpSource;
        if (settings?.enabled !== true) return;
        const address = settings.interface;
        if (typeof address !== 'string' || ipv4ToInt(address) === null) {
            this.log.system.error(
                'dlnaMediaServer.dtcpSource.interface に宅内の IPv4 アドレスを指定してください (DTCP-IP 送出は無効)',
            );
            return;
        }
        this.settings = settings;
        this.interfaceAddress = address;
        const resolved = resolveDlnaConfig(configFile.dlna, {
            rootDir: path.resolve(__dirname, '../../../..'),
            platform: process.platform,
        });
        this.sidecar.start({
            executable: resolved.pythonPath,
            args: ['-m', DlnaConfig.SIDECAR_MODULE],
            cwd: resolved.sidecarDir,
            // Operator 用の受信側認証情報は渡さない。送出用の DTCP_SOURCE_* は親プロセスの環境変数から引き継ぐ
            env: { PYDTCPIP_CERTIFICATE: undefined, PYDTCPIP_PRIVATE_KEY: undefined },
        });
        try {
            await this.startSource();
        } catch (error) {
            this.protocolInfo = null;
            this.log.system.error(`DTCP-IP 送出を開始できません: ${this.describe(error)}`);
            await this.sidecar.stop();
        }
    }

    public async stop(): Promise<void> {
        this.protocolInfo = null;
        this.pending.clear();
        if (this.settings === null) return;
        this.settings = null;
        await this.sidecar.stop();
    }

    public getProtocolInfo(): string | null {
        return this.protocolInfo;
    }

    public getLiveProtocolInfo(): string | null {
        const found = /DTCP1HOST=([0-9.]+);DTCP1PORT=(\d+)/.exec(this.protocolInfo ?? '');
        if (found === null) return null;
        return (
            `http-get:*:application/x-dtcp1;DTCP1HOST=${found[1]};DTCP1PORT=${found[2]};CONTENTFORMAT="video/vnd.dlna.mpeg-tts":` +
            'DLNA.ORG_PN=DTCP_MPEG_TS_JP_T;DLNA.ORG_CI=1;DLNA.ORG_FLAGS=85110000000000000000000000000000'
        );
    }

    public getRecordedProtocolInfo(): string | null {
        const found = /DTCP1HOST=([0-9.]+);DTCP1PORT=(\d+)/.exec(this.protocolInfo ?? '');
        if (found === null) return null;
        return (
            `http-get:*:application/x-dtcp1;DTCP1HOST=${found[1]};DTCP1PORT=${found[2]};CONTENTFORMAT="video/vnd.dlna.mpeg-tts":` +
            'DLNA.ORG_PN=DTCP_MPEG_TS_JP_T;DLNA.ORG_OP=01;DLNA.ORG_CI=1;DLNA.ORG_FLAGS=01710000000000000000000000000000'
        );
    }

    public contentUrl(contentId: string): string {
        return `http://${this.interfaceAddress}:${this.httpPort}/dtcp/${encodeURIComponent(contentId)}`;
    }

    public track(contentId: string, filePath: string): void {
        if (this.protocolInfo !== null && /^[A-Za-z0-9_-]+$/.test(contentId))
            this.pending.set(contentId, { path: filePath });
    }

    public trackLive(contentId: string, upstreamUrl: string): void {
        if (this.protocolInfo === null || !/^[A-Za-z0-9_-]+$/.test(contentId)) return;
        // Browse の Host (Tailscale など別アドレスのことがある) は使わず、この配信が待ち受けている宅内アドレスだけから読む
        let parsed: URL;
        try {
            parsed = new URL(upstreamUrl);
        } catch {
            return;
        }
        const port = parsed.port === '' ? '80' : parsed.port;
        this.pending.set(contentId, { liveUrl: `http://${this.interfaceAddress}:${port}${parsed.pathname}` });
    }

    public trackMedia(contentId: string, upstreamUrl: string): void {
        if (this.protocolInfo === null || !/^[A-Za-z0-9_-]+$/.test(contentId)) return;
        let parsed: URL;
        try {
            parsed = new URL(upstreamUrl);
        } catch {
            return;
        }
        const port = parsed.port === '' ? '80' : parsed.port;
        this.pending.set(contentId, { mediaUrl: `http://${this.interfaceAddress}:${port}${parsed.pathname}` });
    }

    public flush(): Promise<void> {
        if (this.pending.size === 0) return this.chain;
        const items: DtcpContentItem[] = [...this.pending].map(([contentId, target]) => ({ contentId, ...target }));
        this.pending = new Map();
        this.chain = this.chain.then(async () => {
            try {
                for (let i = 0; i < items.length; i += MAX_BATCH) await this.register(items.slice(i, i + MAX_BATCH));
            } catch (error) {
                this.log.system.error(`DTCP-IP 配信対象の登録に失敗しました: ${this.describe(error)}`);
            }
        });
        return this.chain;
    }

    private async startSource(): Promise<void> {
        const result = await this.sidecar.call(
            'startDtcpSource',
            {
                interface: this.interfaceAddress,
                akePort: this.settings?.akePort,
                httpPort: this.settings?.httpPort,
                liveUpstreamPort: this.config().dlnaMediaServer?.port ?? 8200,
                stateFile: STATE_FILE,
            },
            { timeoutMs: START_TIMEOUT_MS },
        );
        this.httpPort = result.httpPort;
        this.protocolInfo = result.protocolInfo;
        this.log.system.info(`DTCP-IP 送出を開始しました (${this.interfaceAddress}:${result.httpPort})`);
    }

    private async register(items: DtcpContentItem[]): Promise<void> {
        try {
            await this.sidecar.call('registerDtcpContent', { items }, { timeoutMs: REGISTER_TIMEOUT_MS });
        } catch (error) {
            // sidecar が再起動した直後は送出が止まっているので、開始し直して 1 回だけ再試行する
            if (!(error instanceof DlnaSidecarError) || error.code !== 'NOT_RUNNING') throw error;
            await this.startSource();
            await this.sidecar.call('registerDtcpContent', { items }, { timeoutMs: REGISTER_TIMEOUT_MS });
        }
    }

    /** 秘密や配信パスを含めず、コードと概要だけを出す */
    private describe(error: unknown): string {
        if (error instanceof DlnaSidecarError) {
            return error.code === 'NOT_CONFIGURED'
                ? '認証情報 (DTCP_SOURCE_CERTIFICATE / DTCP_SOURCE_PRIVATE_KEY) が未設定または不正です'
                : error.code;
        }
        return error instanceof Error ? error.name : 'unknown';
    }
}
