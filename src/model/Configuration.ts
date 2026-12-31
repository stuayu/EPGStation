import * as fs from 'fs';
import { inject, injectable } from 'inversify';
import * as yaml from 'js-yaml';
import * as path from 'path';
import urljoin from 'url-join';
import EncodePresets from '../util/EncodePresets';
import { mergeConfigOverlay, sanitizeConfigOverlay } from './config/ConfigOverlay';
import IConfigFile, { ImportDirInfo } from './IConfigFile';
import IConfiguration from './IConfiguration';
import ILogger from './ILogger';
import ILoggerModel from './ILoggerModel';

/**
 * Configuration
 * コンフィグ設定取得
 */
@injectable()
class Configuration implements IConfiguration {
    private templateConfig: IConfigFile | null = null;
    // config.yml をそのまま読んだ値 (ファイルが正)
    private fileConfig!: IConfigFile;
    // config.yml をそのまま読んだ生の値 (デフォルト値補完前。出自判定に使う)
    private rawFileConfig: Record<string, unknown> = {};
    // GUI から編集された差分を重ねた実効値
    private config!: IConfigFile;
    // DB (app_setting の config キー) から読み込んだ差分
    private overlay: Record<string, unknown> = {};
    private log: ILogger;

    constructor(@inject('ILoggerModel') logger: ILoggerModel) {
        this.log = logger.getLogger();
        this.ensureConfigFile();
        this.ensureEncodeScript();

        try {
            this.templateConfig = this.readConfig(Configuration.CONFIG_TEMPLATE_FILE_PATH, true);
        } catch (err: any) {
            this.templateConfig = null;
        }

        const mainConfigStr = this.readConfigFile(Configuration.CONFIG_FILE_PATH, false);
        this.applyMainConfigString(Configuration.CONFIG_FILE_PATH, mainConfigStr);
        this.config = this.fileConfig;
        this.log.system.info('config.yml read success');

        fs.watchFile(Configuration.CONFIG_FILE_PATH, async () => {
            this.log.system.info('updated config file');
            try {
                const str = await fs.promises.readFile(Configuration.CONFIG_FILE_PATH, 'utf-8');
                // fileConfig と rawFileConfig を同じタイミング・同じ経路で確定させる。
                // formatConfig が例外を投げた場合はどちらも更新前の値のまま維持される
                this.applyMainConfigString(Configuration.CONFIG_FILE_PATH, str);
                // 手編集で config.yml が変わっても GUI の差分は維持する
                this.applyOverlay();
            } catch (err: any) {
                this.log.system.error('read config error');
                this.log.system.error(err);
            }
        });
    }

    /**
     * config.yml が存在しない場合はプラットフォーム別テンプレートから生成する。
     * 既存ファイルは上書きせず、同時起動時の EEXIST も正常として扱う。
     */
    private ensureConfigFile(): void {
        if (fs.existsSync(Configuration.CONFIG_FILE_PATH)) {
            return;
        }

        this.log.system.warn(
            `${Configuration.CONFIG_FILE_PATH} is not found. Generating from ${Configuration.CONFIG_TEMPLATE_FILE_PATH}.`,
        );

        try {
            fs.mkdirSync(path.dirname(Configuration.CONFIG_FILE_PATH), { recursive: true });
            fs.copyFileSync(
                Configuration.CONFIG_TEMPLATE_FILE_PATH,
                Configuration.CONFIG_FILE_PATH,
                fs.constants.COPYFILE_EXCL,
            );
            this.log.system.info(
                `Config file generated at ${Configuration.CONFIG_FILE_PATH} from ${Configuration.CONFIG_TEMPLATE_FILE_PATH}.`,
            );
        } catch (error: unknown) {
            const code = (error as NodeJS.ErrnoException).code;
            if (code === 'EEXIST' && fs.existsSync(Configuration.CONFIG_FILE_PATH)) {
                this.log.system.info(`Config file already generated at ${Configuration.CONFIG_FILE_PATH}.`);
                return;
            }

            this.log.system.fatal(`Failed to generate config file from template: ${String(error)}`);
            throw error;
        }
    }

    /**
     * 生成した config.yml の既定のエンコード設定は config/enc.js を参照しているため、
     * これも同梱のテンプレートから用意しておく。
     * 無くても起動はできる (エンコードを実行したときに失敗する) ので、失敗しても警告に留める
     */
    private ensureEncodeScript(): void {
        const target = Configuration.ENCODE_SCRIPT_PATH;
        if (fs.existsSync(target) === true) {
            return;
        }

        const template = `${target}.template`;
        if (fs.existsSync(template) === false) {
            return;
        }

        try {
            fs.copyFileSync(template, target, fs.constants.COPYFILE_EXCL);
            this.log.system.info(`encode script generated at ${target} from ${template}.`);
        } catch (error: unknown) {
            if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
                // 他プロセスが先に作成した (正常)
                return;
            }
            this.log.system.warn(`failed to generate encode script from ${template}`);
            this.log.system.warn(error);
        }
    }

    /**
     * ファイルを同期的に読み込む。読み取り以外の副作用は持たない
     * @param configPath: ファイルパス
     * @param isWarning エラーを warning でログに残すか (false の場合 fatal)
     * @return string
     */
    private readConfigFile(configPath: string, isWarning: boolean): string {
        try {
            return fs.readFileSync(configPath, 'utf-8');
        } catch (error: unknown) {
            if (isWarning) {
                this.log.system.warn(error);
            } else {
                this.log.system.fatal(error);
            }
            throw error;
        }
    }

    /**
     * read config
     * 副作用を持たない純粋な読み取り関数 (テンプレートの読み込みに使う)
     * @param configPath: ファイルパス
     * @param isWarning エラーを warning でログに残すか
     * @return IConfigFile
     */
    private readConfig(configPath: string, isWarning: boolean): IConfigFile {
        const str = this.readConfigFile(configPath, isWarning);

        const loadedConfig: unknown = yaml.load(str);
        if (typeof loadedConfig !== 'object' || loadedConfig === null) {
            throw new Error(`${configPath} does not contain a valid configuration object.`);
        }

        return this.formatConfig(loadedConfig as IConfigFile);
    }

    /**
     * config.yml (メイン設定ファイル) の文字列を解析し、fileConfig と
     * 出所判定用の生スナップショット rawFileConfig を同じタイミングで確定させる。
     * formatConfig が例外を投げた場合はここで throw され、
     * fileConfig / rawFileConfig のどちらも更新前の値のまま維持される
     * (初回読み込み・fs.watchFile による再読み込みの両方から呼ばれる)
     * @param configPath: エラーメッセージ用のファイルパス
     * @param str: 読み込んだ config.yml の文字列
     */
    private applyMainConfigString(configPath: string, str: string): void {
        const loadedConfig: unknown = yaml.load(str);
        if (typeof loadedConfig !== 'object' || loadedConfig === null) {
            throw new Error(`${configPath} does not contain a valid configuration object.`);
        }

        // デフォルト値補完で loadedConfig が書き換えられる前にスナップショットを取る
        const rawSnapshot = JSON.parse(JSON.stringify(loadedConfig));
        // formatConfig が例外を投げた場合、下の代入には到達しない
        const formatted = this.formatConfig(loadedConfig as IConfigFile);

        this.rawFileConfig = rawSnapshot;
        this.fileConfig = formatted;
    }

    /**
     * 引数で渡された config のデフォルト値設定 & 整形
     * @param newConfig: IConfigFile
     * @return IConfigFile
     */
    private formatConfig(newConfig: IConfigFile): IConfigFile {
        if (newConfig.listenLoopbackOnly !== undefined && typeof newConfig.listenLoopbackOnly !== 'boolean') {
            throw new Error('listenLoopbackOnly must be a YAML boolean');
        }
        this.setTemplateValues(newConfig);

        // http or https の設定が存在するかチェック
        if (
            typeof newConfig.port === 'undefined' &&
            (typeof newConfig.https === 'undefined' ||
                typeof newConfig.https.port === 'undefined' ||
                typeof newConfig.https.key === 'undefined' ||
                typeof newConfig.https.cert === 'undefined')
        ) {
            this.log.system.fatal('port setting error');
            throw new Error('PortSettingError');
        }

        // set apiServes
        if (newConfig.apiServers.length === 0) {
            newConfig.apiServers.push(`http://localhost:${newConfig.port}`);
        }

        // subDirectory のパス整形
        if (typeof newConfig.subDirectory !== 'undefined') {
            newConfig.subDirectory = urljoin('/', newConfig.subDirectory).replace(/\/$/, '');
        }

        // recorded のパス整形
        for (let i = 0; i < newConfig.recorded.length; i++) {
            newConfig.recorded[i].path = this.directoryFormatting(newConfig.recorded[i].path);
        }

        // recorded の中に tmp があったら削除する
        newConfig.recorded = newConfig.recorded.filter(r => {
            return r.name !== 'tmp';
        });

        // recordedTmp のパス整形
        if (typeof newConfig.recordedTmp !== 'undefined') {
            newConfig.recordedTmp = this.directoryFormatting(newConfig.recordedTmp);
        }

        // thumbnail のパス整形
        newConfig.thumbnail = this.directoryFormatting(newConfig.thumbnail);

        // streamfiles のパス整形
        newConfig.streamFilePath = this.directoryFormatting(newConfig.streamFilePath);

        // encodePresets からの encode / stream.profiles 自動生成 (手書きの設定があればそちらを優先する)
        EncodePresets.applyToConfig(newConfig);

        return newConfig;
    }

    /**
     * config デフォルト値をセットする
     * @param config: IConfigFile
     */
    private setTemplateValues(config: IConfigFile): void {
        for (const key in Configuration.DEFAULT_VALUE) {
            if (typeof (<any>config)[key] === 'undefined') {
                (<any>config)[key] = (<any>Configuration.DEFAULT_VALUE)[key];
            }
        }

        // stream のデフォルト値設定
        if (this.templateConfig !== null && typeof config.stream !== 'undefined') {
            if (typeof config.stream.live !== 'undefined' && typeof config.stream.live.ts !== 'undefined') {
                if (typeof config.stream.live.ts.m2ts === 'undefined') {
                    config.stream.live.ts.m2ts = this.templateConfig.stream?.live?.ts?.m2ts;
                }
                if (typeof config.stream.live.ts.m2tsll === 'undefined') {
                    config.stream.live.ts.m2tsll = this.templateConfig.stream?.live?.ts?.m2tsll;
                }
                if (typeof config.stream.live.ts.webm === 'undefined') {
                    config.stream.live.ts.webm = this.templateConfig.stream?.live?.ts?.webm;
                }
                if (typeof config.stream.live.ts.mp4 === 'undefined') {
                    config.stream.live.ts.mp4 = this.templateConfig.stream?.live?.ts?.mp4;
                }
                if (typeof config.stream.live.ts.hls === 'undefined') {
                    config.stream.live.ts.hls = this.templateConfig.stream?.live?.ts?.hls;
                }
            }

            if (typeof config.stream.recorded !== 'undefined') {
                if (typeof config.stream.recorded.ts !== 'undefined') {
                    if (typeof config.stream.recorded.ts.webm === 'undefined') {
                        config.stream.recorded.ts.webm = this.templateConfig.stream?.recorded?.ts?.webm;
                    }
                    if (typeof config.stream.recorded.ts.mp4 === 'undefined') {
                        config.stream.recorded.ts.mp4 = this.templateConfig.stream?.recorded?.ts?.mp4;
                    }
                    if (typeof config.stream.recorded.ts.hls === 'undefined') {
                        config.stream.recorded.ts.hls = this.templateConfig.stream?.recorded?.ts?.hls;
                    }
                }
                if (typeof config.stream.recorded.encoded !== 'undefined') {
                    if (typeof config.stream.recorded.encoded.webm === 'undefined') {
                        config.stream.recorded.encoded.webm = this.templateConfig.stream?.recorded?.encoded?.webm;
                    }
                    if (typeof config.stream.recorded.encoded.mp4 === 'undefined') {
                        config.stream.recorded.encoded.mp4 = this.templateConfig.stream?.recorded?.encoded?.mp4;
                    }
                    if (typeof config.stream.recorded.encoded.hls === 'undefined') {
                        config.stream.recorded.encoded.hls = this.templateConfig.stream?.recorded?.encoded?.hls;
                    }
                }
            }
        }
    }

    /**
     * 引数で渡されたディレクトリの末尾のパス区切り文字を削除する
     * @param dir: ディレクトリパス
     */
    private directoryFormatting(dir: string): string {
        return dir.replace('%ROOT%', Configuration.ROOT_PATH).replace(new RegExp(`\\${path.sep}$`), '');
    }

    /**
     * コンフィグ設定を返す
     */
    public getConfig(): IConfigFile {
        return JSON.parse(JSON.stringify(this.config));
    }

    /**
     * 取り込みフォルダー (importDirs) の現在の値を、コピーせずに返す。書き換えないこと
     * @return ImportDirInfo[]
     */
    public getImportDirs(): ImportDirInfo[] {
        return this.config.importDirs ?? [];
    }

    /**
     * config.yml をそのまま読んだ値を返す (GUI で「ファイルの値」を見せるために使う)
     * @return IConfigFile
     */
    public getFileConfig(): IConfigFile {
        return JSON.parse(JSON.stringify(this.fileConfig));
    }

    /**
     * config.yml をそのまま読んだ生の値を返す (デフォルト値補完前のスナップショット)
     * @return Record<string, unknown>
     */
    public getRawFileConfig(): Record<string, unknown> {
        return JSON.parse(JSON.stringify(this.rawFileConfig));
    }

    /**
     * 既定値 (Configuration.DEFAULT_VALUE) のコピーを返す
     * @return Record<string, unknown>
     */
    public getDefaultValue(): Record<string, unknown> {
        return JSON.parse(JSON.stringify(Configuration.DEFAULT_VALUE));
    }

    /**
     * 現在適用している差分を返す
     * @return Record<string, unknown>
     */
    public getOverlay(): Record<string, unknown> {
        return JSON.parse(JSON.stringify(this.overlay));
    }

    /**
     * GUI から編集された差分を適用する。
     * DB から読み込んだ直後と、設定が更新されたときに呼ばれる
     * @param overlay: unknown
     */
    public setOverlay(overlay: unknown): void {
        this.overlay = sanitizeConfigOverlay(overlay);
        this.applyOverlay();
    }

    /**
     * config.yml + 差分から実効値を組み立て直す。
     * 差分にはテンプレート由来の既定値補完も効かせるため formatConfig を通す
     */
    private applyOverlay(): void {
        if (Object.keys(this.overlay).length === 0) {
            this.config = this.fileConfig;

            return;
        }
        try {
            this.config = this.formatConfig(mergeConfigOverlay(this.fileConfig, this.overlay));
        } catch (err: any) {
            // 差分が壊れていても config.yml だけで動作を続ける (画面から設定を直せる状態を保つ)
            this.log.system.error('failed to apply config overlay');
            this.log.system.error(err);
            this.config = this.fileConfig;
        }
    }
}

namespace Configuration {
    export const CONFIG_FILE_PATH = path.join(__dirname, '..', '..', 'config', 'config.yml');
    export const ENCODE_SCRIPT_PATH = path.join(__dirname, '..', '..', 'config', 'enc.js');
    export const CONFIG_TEMPLATE_FILE_PATH =
        process.platform === 'win32'
            ? path.join(__dirname, '..', '..', 'config', 'config-win.yml.template')
            : path.join(__dirname, '..', '..', 'config', 'config.yml.template');
    export const ROOT_PATH = path.join(__dirname, '..', '..').replace(new RegExp(`\\${path.sep}$`), '');

    export const DEFAULT_VALUE: IConfigFile = {
        power: {
            enabled: false,
            afterRecording: 'none',
            idleMinutes: 10,
            minGapMinutes: 30,
            wakeBeforeSec: 300,
            commands: {},
        },
        featureFlags: {},
        liveTimeshiftMinutes: 0,
        aiAssist: {
            naturalSearch: { enabled: false },
            programSummary: { enabled: false },
            recordedQuestion: { enabled: false },
            maxCallsPerDay: 20,
            maxInputChars: 12000,
            maxCaptionChars: 10000,
            allowNonAdmin: false,
        },
        heavyAnalysis: {
            windowStart: '01:00',
            windowEnd: '06:00',
            recordingStartGuardMinutes: 15,
            maxActiveRecordings: 0,
            d1: { enabled: false, command: '', args: [] },
            d2: { enabled: false, command: '', args: [], programGenres: [0, 2] },
        },
        analysisBackfill: {
            enabled: false,
            windowStart: '02:00',
            windowEnd: '05:00',
            maxPerNight: 20,
        },
        torne: { enabled: true },
        gGuide: {
            enabled: false,
            intervalMinutes: 360,
            types: ['otd', 'bsd', 'cs1', 'cs2', 'b4k'],
            cacheDir: 'data/gguide',
            userKeySeed: '',
        },
        cmDetection: { enabled: false, engine: 'silence', runOnImport: true },
        reservation: {
            scheduler: 'planner',
            samePriorityOrder: 'earlier',
            tunerHandoffMaxTailLossSec: 15,
            tunerHandoffEpgTimeoutMs: 3000,
            allowedHeadLossSec: 15,
            onAirReserveWindowMinutes: 15,
            broadcastStatusFallbackTtlSec: 300,
            broadcastStatusFallbackTimeoutMs: 3000,
        },
        mirakurunPath: 'http+unix://%2Fvar%2Frun%2Fmirakurun.sock/',
        backends: [],
        apiServers: [],
        isAllowAllCORS: false,
        dbtype: 'sqlite',
        needToReplaceEnclosingCharacters: true,
        isHideDuplicateSubChannel: true,
        epgUpdateIntervalTime: 10,
        epgFullRefreshIntervalTime: 360,
        epgPolling: {
            enabled: true,
            intervalSec: 60,
            maxChannels: 8,
            fullRequestTimeoutMs: 600000,
            silentDisconnectThreshold: 2,
            periodicRefreshStartHour: 0,
            periodicRefreshEndHour: 0,
            periodicRefreshWeekdays: [0, 1, 2, 3, 4, 5, 6],
            periodicQuietBeforeRecordingSec: 0,
        },
        epgRetentionTime: 0,
        conflictPriority: 1,
        recPriority: 2,
        streamingPriority: 0,
        timeSpecifiedStartMargin: 1,
        timeSpecifiedEndMargin: 1,
        recordedFormat: '%YEAR%年%MONTH%月%DAY%日%HOUR%時%MIN%分%SEC%秒-%TITLE%',
        recordedFileExtension: '.ts',
        recorded: [
            {
                name: 'recorded',
                path: path.join(__dirname, '..', '..', 'recorded'),
            },
        ],
        recordedHistoryRetentionPeriodDays: 90,
        importDirs: [],
        importDefaultMode: 'register',
        importFileNamePatterns: [],
        importWatch: false,
        importWatchIntervalSec: 300,
        importWatchRealtime: true,
        importWatchOnMissing: 'mark',
        importWatchMissingGraceSec: 3600,
        importWatchOnDirRemoved: 'keep',
        recording: {
            resultRetentionDays: 90,
            programStreamMode: 'service',
            reconnectEnabled: true,
            reconnectInitialDelayMs: 500,
            reconnectMaxDelayMs: 5000,
            reconnectJitterPercent: 0,
            reconnectFirstDataTimeoutMs: 10000,
            reconnectStableMs: 30000,
            reconnectGapLimit: 100,
            streamSilenceTimeoutMs: 0,
            writeBackpressureTimeoutMs: 0,
            tunerBusyRetryIntervalMs: 2000,
            shareUpstreamStream: true,
            undefinedDurationExtensionMinutes: 30,
            undefinedDurationExtensionLeadSec: 60,
            eventRelayCheckLeadSec: 20,
            eventRelayTimeToleranceMinutes: 180,
        },
        observability: {
            otel: {
                enabled: false,
                serviceName: 'epgstation',
            },
        },
        storageLimitCheckIntervalTime: 60,
        thumbnail: path.join(__dirname, '..', '..', 'thumbnail'),
        thumbnailCmd:
            '%FFMPEG% -ss %THUMBNAIL_POSITION% -y -i %INPUT% -vframes 1 -f image2 -s %THUMBNAIL_SIZE% %OUTPUT%',
        thumbnailSize: '480x270',
        thumbnailPosition: 5,
        thumbnailFormat: 'jpeg',
        thumbnailProfile: 'balanced',
        thumbnailCandidateCount: 20,
        thumbnailSearchDuration: 1200,
        thumbnailStorageRoot: '',
        thumbnailPosterWidth: 1280,
        dropLog: path.join(__dirname, '..', '..', 'drop'),
        uploadTempDir: path.join(__dirname, '..', '..', 'data', 'upload'),
        captureStorageRoot: path.join(__dirname, '..', '..', 'data', 'captures'),
        isEnabledDropCheck: false,
        ffmpeg: '/usr/local/bin/ffmpeg',
        ffprobe: '/usr/local/bin/ffprobe',
        ffprobeTimeout: 30,
        audioBoost: 2.0,
        hardwareEncoder: 'auto',
        encodeProcessNum: 1,
        streamProcessNum: 4,
        concurrentEncodeNum: 0,
        encode: [],
        isSuppressReservesUpdateAllLog: false,
        urlscheme: {
            m2ts: {
                ios: 'vlc-x-callback://x-callback-url/stream?url=PROTOCOL%3A%2F%2FADDRESS"',
                android: 'intent://ADDRESS#Intent;action=android.intent.action.VIEW;type=video/*;scheme=PROTOCOL;end',
            },
            video: {
                ios: 'infuse://x-callback-url/play?url=PROTOCOL://ADDRESS',
                android: 'intent://ADDRESS#Intent;action=android.intent.action.VIEW;type=video/*;scheme=PROTOCOL;end',
            },
            download: {
                ios: 'vlc-x-callback://x-callback-url/stream?url=PROTOCOL%3A%2F%2FADDRESS&filename=FILENAME',
            },
        },
        streamFilePath: path.join(__dirname, '..', '..', 'data', 'streamfiles'),
        // DLNA sidecar は既定で起動しない (既存環境の挙動を変えない)
        dlna: {
            enabled: false,
            pythonPath: process.platform === 'win32' ? 'python' : 'python3',
            sidecarDir: path.join(__dirname, '..', '..', 'dlna-sidecar'),
            discoverIntervalSec: 600,
        },
        // レコーダーとの転送ジョブ。dlna.enabled が false の間は使われない
        transfer: {
            maxConcurrent: 1,
            waitWhileRecordingCount: 1,
            finalizeDelaySec: 0,
            receivePort: 57000,
        },
        // DLNA MediaServer (録画の公開)。既定は有効
        dlnaMediaServer: {
            enabled: true,
            port: 8200,
            friendlyName: 'EPGStation',
            interface: null,
        },
    };
}

export default Configuration;
