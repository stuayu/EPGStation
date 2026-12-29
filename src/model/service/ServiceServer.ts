import { ServiceListeners } from '../../util/ServiceLifetime';
import cors from 'cors';
import express, { NextFunction, Request, Response } from 'express';
import * as openapi from 'express-openapi';
import * as fs from 'fs';
import * as http from 'http';
import * as https from 'https';
import { inject, injectable } from 'inversify';
import * as yaml from 'js-yaml';
import * as log4js from 'log4js';
import { mkdirp } from 'mkdirp';
import multer from 'multer';
import { OpenAPIV3 } from 'openapi-types';
import * as path from 'path';
import type { ServeStaticOptions } from 'serve-static';
import urljoin from 'url-join';
import FileUtil from '../../util/FileUtil';
import { toSafeOpenApiErrorLog, toSafeRequestError } from '../../util/RequestErrorUtil';
import { CAPTURE_MAX_BYTES } from '../capture/CaptureImageInspector';
import IAuthModel from '../auth/IAuthModel';
import IRecordingSessionDB from '../db/IRecordingSessionDB';
import IRecordedDB from '../db/IRecordedDB';
import IEncodeProcessManageModel from './encode/IEncodeProcessManageModel';
import ContinuationPreviewHttp from './playback/ContinuationPreviewHttp';
import { previewConfigured } from './playback/ContinuationPreviewConfig';
import { acquireRecordingReference } from './RecordingReferenceScope';
import IStreamManageModel from './stream/manager/IStreamManageModel';
import DownloadShareHttp from '../downloadShare/DownloadShareHttp';
import { isDownloadShareIdle } from '../downloadShare/DownloadShareIdleProbe';
import IDlnaMediaServerManageModel from '../dlna/server/IDlnaMediaServerManageModel';
import DownloadShareStore from '../downloadShare/DownloadShareStore';
import DownloadShareAuditLog from '../downloadShare/DownloadShareAuditLog';
import INotificationDispatcher from '../notification/INotificationDispatcher';
import DownloadShareManager from '../downloadShare/DownloadShareManager';
import {
    isAdminApiPath,
    isAnonymousApiRequestAllowed,
    isLoginRequiredApiPath,
    isMediaApiPath,
    isPublicApiPath,
    toApiPath,
} from '../auth/AuthGuard';
import { SESSION_COOKIE_NAME } from '../auth/SessionCookie';
import { readCookie } from '../auth/SessionToken';
import container from '../ModelContainer';
import IConfigFile from '../IConfigFile';
import IConfiguration from '../IConfiguration';
import ILogger from '../ILogger';
import ILoggerModel from '../ILoggerModel';
import IVideoApiModel from '../api/video/IVideoApiModel';
import IDataBroadcastingWebSocketServer from './dataBroadcasting/IDataBroadcastingWebSocketServer';
import IServiceServer from './IServiceServer';
import ISnsTimelineWebSocketServer from './sns/ISnsTimelineWebSocketServer';
import compression from 'compression';
import ISocketIOManageModel from './socketio/ISocketIOManageModel';
import IHLSMemoryStoreModel from './stream/util/IHLSMemoryStoreModel';

/** 圧縮してはいけない配信・WebSocket 系リクエストを除外する判定。 */
export const shouldCompressRequest = (pathname: string): boolean => {
    const excludedPrefixes = [
        '/streamfiles',
        '/api/streams',
        '/api/videos',
        '/socket.io',
        '/api/dataBroadcasting/ws',
        '/api/sns/ws',
    ];
    return excludedPrefixes.every(prefix => pathname !== prefix && pathname.startsWith(`${prefix}/`) === false);
};

const swaggerdist = require('swagger-ui-dist');

interface PackageMetadata {
    name: string;
    version: string;
}

const isPackageMetadata = (value: unknown): value is PackageMetadata => {
    return (
        typeof value === 'object' &&
        value !== null &&
        typeof (value as Record<string, unknown>).name === 'string' &&
        typeof (value as Record<string, unknown>).version === 'string'
    );
};

@injectable()
class ServiceServer implements IServiceServer {
    // 起動時のメタデータ一括解析の 1 回あたりの件数
    private static readonly VIDEO_METADATA_ANALYZE_CHUNK = 20;
    // application/json ボディの上限。SNS 投稿 (`POST /api/sns/post`) は画像を data URL (base64) で
    // JSON ボディに含めて送るため、express.json() の既定 100kb では 1 枚のキャプチャ (最大 1.9MB 相当、
    // base64 で約 2.5MB) すら収まらず必ず 413 Payload Too Large になる。4 枚まで添付できる想定で余裕を持たせる
    // (client/src/components/watch/sns/SnsCaptureAttachment.vue の TARGET_MAX_BYTES / maxAttached と対応)
    private static readonly JSON_BODY_LIMIT = '20mb';

    private readonly listeners = new ServiceListeners(err => this.log.system.error(err));
    private log: ILogger;
    private config: IConfigFile;
    private readonly previewLogger: ILoggerModel;
    private socketIoManageModel: ISocketIOManageModel;
    private hlsMemoryStore: IHLSMemoryStoreModel;
    private dataBroadcastingWebSocketServer: IDataBroadcastingWebSocketServer;
    private snsTimelineWebSocketServer: ISnsTimelineWebSocketServer;
    private app = express();
    private downloadShareHttp: DownloadShareHttp | null = null;
    private previewHttp: ContinuationPreviewHttp | null = null;
    public async stopContinuationPreviews(): Promise<boolean> {
        return this.previewHttp ? await this.previewHttp.shutdown() : true;
    }

    constructor(
        @inject('ILoggerModel') logger: ILoggerModel,
        @inject('IConfiguration') configuration: IConfiguration,
        @inject('ISocketIOManageModel')
        socketIoManageModel: ISocketIOManageModel,
        @inject('IHLSMemoryStoreModel') hlsMemoryStore: IHLSMemoryStoreModel,
        @inject('IDataBroadcastingWebSocketServer') dataBroadcastingWebSocketServer: IDataBroadcastingWebSocketServer,
        @inject('ISnsTimelineWebSocketServer') snsTimelineWebSocketServer: ISnsTimelineWebSocketServer,
    ) {
        this.previewLogger = logger;
        this.log = logger.getLogger();
        this.config = configuration.getConfig();
        this.socketIoManageModel = socketIoManageModel;
        this.hlsMemoryStore = hlsMemoryStore;
        this.dataBroadcastingWebSocketServer = dataBroadcastingWebSocketServer;
        this.snsTimelineWebSocketServer = snsTimelineWebSocketServer;

        this.init();
    }

    /**
     * 初期化処理
     */
    private init(): void {
        // Dedicated sharing endpoints must run before the access logger to avoid logging bearer URLs.
        // Other routes continue through the existing authentication guard unchanged.
        const downloadShare = new DownloadShareHttp(
            this.createUrl('/api'),
            container.get<IAuthModel>('IAuthModel'),
            container.get<IConfiguration>('IConfiguration'),
            container.get<DownloadShareStore>('DownloadShareStore'),
            container.get<DownloadShareManager>('DownloadShareManager'),
            () => this.log.system.error('download share request failed'),
            container.get<DownloadShareAuditLog>('DownloadShareAuditLog'),
            {
                prepareShareTargets: () =>
                    container.get<INotificationDispatcher>('INotificationDispatcher').prepareShareTargets(),
            },
            () => {
                const streams = container.get<IStreamManageModel>('IStreamManageModel');
                const sessions = container.get<IRecordingSessionDB>('IRecordingSessionDB');
                return isDownloadShareIdle({
                    getStreamCount: () => streams.getStreamInfos(true).length,
                    getDlnaActivity: () =>
                        container.get<IDlnaMediaServerManageModel>('IDlnaMediaServerManageModel').getActivity(),
                    findSessions: state => sessions.findByState(state),
                });
            },
        );
        downloadShare.mount(this.app);
        this.downloadShareHttp = downloadShare;
        if (previewConfigured(this.config)) {
            this.previewHttp = new ContinuationPreviewHttp(
                this.createUrl('/api/recording-preview'),
                container.get<IAuthModel>('IAuthModel'),
                {
                    config: () => container.get<IConfiguration>('IConfiguration').getConfig(),
                    sessions: container.get<IRecordingSessionDB>('IRecordingSessionDB'),
                    records: container.get<IRecordedDB>('IRecordedDB'),
                    acquire: acquireRecordingReference,
                },
                this.previewLogger,
                container.get<IStreamManageModel>('IStreamManageModel'),
                container.get<IEncodeProcessManageModel>('IStreamProcessManageModel'),
                (req, res, store) =>
                    this.serveInMemoryHLSFile(
                        req,
                        res,
                        () => {
                            res.status(404).end();
                        },
                        store,
                    ),
            );
            this.previewHttp.mount(this.app);
        } else {
            this.app.use(this.createUrl('/api/recording-preview'), (_req, res) => {
                res.status(404).end();
            });
        }
        this.setLog();
        this.app.use(
            compression({
                filter: (req: Request, res: Response) =>
                    shouldCompressRequest(req.path) && compression.filter(req, res),
            }),
        );
        const api = this.getApiDocument(ServiceServer.API_YML);
        if (this.config.isAllowAllCORS === true) {
            this.app.use(cors());
        }
        this.setSwaggerUI();
        this.createUploadDir();
        this.setAuthGuard();
        this.initOpenApi(api);
        this.setStaticFiles();
    }

    /**
     * 認証ガードの設定。
     * config.yml で auth.enabled が true のときだけ有効になり、
     * API・サムネイル・配信ファイルへの未認証アクセスを 401 で弾く。
     * クライアントの静的ファイルはログイン画面を表示するために素通しする
     */
    private setAuthGuard(): void {
        const authModel = container.get<IAuthModel>('IAuthModel');
        const apiBase = this.createUrl('/api');
        const protectedPrefixes = [this.createUrl('/thumbnail'), this.createUrl('/streamfiles')].map(prefix =>
            prefix.toLowerCase(),
        );

        this.app.use(async (req, res, next) => {
            if (authModel.isEnabled() === false) {
                next();

                return;
            }

            const apiPath = toApiPath(req.url, apiBase);
            // Express の静的配信も大文字小文字を区別しないので、同じ基準で判定する
            const filePath = req.url.split('?')[0].toLowerCase();
            const isProtectedFile = protectedPrefixes.some(
                prefix => filePath === prefix || filePath.startsWith(`${prefix}/`),
            );
            // API でもサムネイル/配信でもない = クライアントの静的ファイルなので認証不要
            if (apiPath === null && isProtectedFile === false) {
                next();

                return;
            }
            if (apiPath !== null && isPublicApiPath(apiPath) === true) {
                next();

                return;
            }

            try {
                const token = readCookie(req.headers.cookie, SESSION_COOKIE_NAME);
                let payload = await authModel.verify(token);

                // 外部プレイヤー・IPTV クライアントは Cookie を送れないため、
                // 動画配信系に限りクエリのアクセストークンでも認証を通す
                if (payload === null && apiPath !== null && isMediaApiPath(req.method, apiPath) === true) {
                    const query = new URL(req.url, 'http://localhost').searchParams.get('token');
                    payload = await authModel.verifyMediaToken(query);
                }

                const isAdminRequest = apiPath !== null && isAdminApiPath(apiPath, req.method) === true;

                if (payload === null) {
                    // 匿名許可時も読み取り系メソッドだけを通し、書き込み系 API は認証を要求する
                    // 管理者 API と、ログイン必須の API (外部機器の録画など) は、匿名許可でも通さない
                    const requiresLogin =
                        isAdminRequest === true || (apiPath !== null && isLoginRequiredApiPath(apiPath));
                    if (isAnonymousApiRequestAllowed(req.method, authModel.isAnonymousAllowed(), requiresLogin)) {
                        next();

                        return;
                    }

                    res.status(401).json({ code: 401, message: 'Unauthorized' });

                    return;
                }
                // システム全体に影響する API はシステム管理者だけに許す
                if (isAdminRequest === true && payload.role !== 'admin') {
                    res.status(403).json({ code: 403, message: 'Forbidden' });

                    return;
                }
            } catch (err) {
                this.log.system.error(err);
                res.status(500).json({ code: 500, message: 'AuthCheckFailed' });

                return;
            }
            next();
        });
    }

    /**
     * log の設定
     */
    private setLog(): void {
        this.app.use(log4js.connectLogger(this.log.access, { level: 'info' }));
    }

    /**
     * api.yml の読み込み
     * @param ymlPath: api.yml のファイルパス
     * @return OpenAPIV3.Document
     */
    private getApiDocument(ymlPath: string): OpenAPIV3.Document {
        const api = <OpenAPIV3.Document>yaml.load(fs.readFileSync(ymlPath, 'utf-8'));

        // host 設定
        api.servers = this.config.apiServers.map(url => {
            return {
                url: urljoin(url, this.createUrl('/api')),
            };
        });

        // set title and version
        const packageJson: unknown = JSON.parse(fs.readFileSync(ServiceServer.PACKAGE_JSON, 'utf-8'));
        if (!isPackageMetadata(packageJson)) {
            throw new Error('InvalidPackageMetadata');
        }
        api.info.title = packageJson.name;
        api.info.version = packageJson.version;

        return api;
    }

    /**
     * Open Api 設定
     * @param api: OpenAPIV3.Document
     */
    private initOpenApi(api: OpenAPIV3.Document): void {
        // Express 5 では req.query がアクセスごとに再パースされる getter となり、
        // express-openapi の型変換 (coercion) 結果が保持されないため、自前プロパティとして実体化する
        this.app.use((req, _res, next) => {
            const query = req.query;
            Object.defineProperty(req, 'query', {
                value: query,
                writable: true,
                enumerable: true,
                configurable: true,
            });
            next();
        });

        openapi.initialize({
            apiDoc: api,
            app: this.app,
            docsPath: '/docs',
            consumesMiddleware: {
                'application/json': express.json({ limit: ServiceServer.JSON_BODY_LIMIT }),
                'text/text': express.text(),
                'multipart/form-data': (req, res, next) => {
                    this.uploadFile(req, res, next);
                },
            },
            errorMiddleware: (err, _req, res, _next) => {
                // 受信本文 (err.body) や入力値をログ・応答へ出さない (認証情報などの秘密値を含みうるため)
                const safe = toSafeRequestError(err);
                this.log.system.error(
                    `request error: ${safe.status} ${safe.type ?? 'unknown'} ${JSON.stringify(safe.errors ?? [])}`,
                );
                res.status(safe.status);
                res.json(
                    typeof safe.errors === 'undefined'
                        ? { message: safe.message }
                        : { message: safe.message, errors: safe.errors },
                );
            },
            errorTransformer: openApi => {
                this.log.system.error(toSafeOpenApiErrorLog(openApi));
                const message =
                    typeof openApi === 'object' && openApi !== null && 'message' in openApi
                        ? String(openApi.message)
                        : 'OpenAPI validation error';

                const log = toSafeOpenApiErrorLog(openApi);

                return { path: log.path, location: log.location, message };
            },
            exposeApiDocs: true,
            paths: ServiceServer.API_DIR,
        });
    }

    /**
     * ファイル読み込み url 設定
     */
    private setStaticFiles(): void {
        // static files
        this.app.use(
            this.createUrl('/img'),
            express.static(path.join(__dirname, '..', '..', '..', 'img'), this.getStaticOptions()),
        );

        // thumbnail
        this.app.use(
            this.createUrl('/thumbnail'),
            express.static(this.config.thumbnailStorageRoot || this.config.thumbnail, this.getStaticOptions()),
        );

        // 配信のファイル名は次の配信でも使い回す。CDN やブラウザに残ると、古い初期化セグメントを
        // 読んで再生できなくなるので保存させない (Cloudflare は指定が弱いと 4 時間に書き換える)
        this.app.use(this.createUrl('/streamfiles'), (_req, res, next) => {
            res.setHeader('Cache-Control', 'no-store');
            next();
        });

        // in-memory HLS (ディスクに書き出さないライブ / 録画済み HLS 配信)
        // メモリストアに存在しないファイルは next() で従来のディスク配信 (express.static) へフォールバックする
        this.app.get(this.createUrl('/streamfiles/:filename'), (req, res, next) => {
            this.serveInMemoryHLSFile(req, res, next).catch(err => {
                this.log.system.error('serve in-memory HLS file error');
                this.log.system.error(err);
                if (res.headersSent === false) {
                    res.status(500).end();
                }
            });
        });

        // streamFile
        this.app.use(
            this.createUrl('/streamfiles'),
            express.static(this.config.streamFilePath, this.getStaticOptions()),
        );

        // client
        this.app.use(this.createUrl('/'), express.static(ServiceServer.CLIENT_DIR, this.getStaticOptions()));
    }

    /**
     * in-memory HLS のプレイリスト・セグメント・パート配信
     * メモリストアに存在しない場合は next() を呼び、従来のディスク配信へフォールバックする
     *
     * LL-HLS のブロッキングプレイリスト要求 (_HLS_msn / _HLS_part) と
     * #EXT-X-PRELOAD-HINT による未生成パートの先行要求は、生成されるまで応答を保留する
     */
    private async serveInMemoryHLSFile(
        req: Request,
        res: Response,
        next: NextFunction,
        store: IHLSMemoryStoreModel = this.hlsMemoryStore,
    ): Promise<void> {
        const filename = req.params.filename;
        if (typeof filename !== 'string') {
            next();

            return;
        }

        // マスタープレイリスト / 単一トラックのプレイリスト: stream{id}.m3u8
        // 複数音声トラック分解モード (role: 'v' のエントリが存在する) のときはマスタープレイリストを返す
        const playlistMatch = /^stream(\d+)\.m3u8$/.exec(filename);
        if (playlistMatch !== null) {
            const streamId = parseInt(playlistMatch[1], 10);

            if (store.has(streamId, 'v') === true) {
                const audioTracks: { role: 'a0' | 'a1'; name: string; isDefault: boolean }[] = [];
                if (store.has(streamId, 'a0') === true) {
                    audioTracks.push({ role: 'a0', name: '主音声', isDefault: true });
                }
                if (store.has(streamId, 'a1') === true) {
                    audioTracks.push({ role: 'a1', name: '副音声', isDefault: false });
                }
                const master = store.getMasterPlaylist(streamId, audioTracks);
                if (master === null) {
                    res.status(404).end();

                    return;
                }

                res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
                res.setHeader('Cache-Control', 'no-store');
                res.status(200).send(master);

                return;
            }

            if (store.has(streamId) === false) {
                next();

                return;
            }

            await this.respondInMemoryHLSPlaylist(req, res, streamId, undefined, store);

            return;
        }

        // 複数音声トラック分解モードのロール別メディアプレイリスト: stream{id}v.m3u8 / stream{id}a0.m3u8 / stream{id}a1.m3u8
        const rolePlaylistMatch = /^stream(\d+)(v|a0|a1)\.m3u8$/.exec(filename);
        if (rolePlaylistMatch !== null) {
            const streamId = parseInt(rolePlaylistMatch[1], 10);
            const role = rolePlaylistMatch[2] as 'v' | 'a0' | 'a1';
            if (store.has(streamId, role) === false) {
                next();

                return;
            }

            await this.respondInMemoryHLSPlaylist(req, res, streamId, role, store);

            return;
        }

        // Explicit versioned recorded-fragment init. Never fall back to a disk path.
        const generationMatch = /^stream(\d+)(v|a0|a1)?-init-g(\d+)\.mp4$/.exec(filename);
        if (generationMatch !== null) {
            const streamId = Number(generationMatch[1]),
                generation = Number(generationMatch[3]);
            const data =
                generationMatch[2] === undefined &&
                Number.isSafeInteger(streamId) &&
                streamId >= 0 &&
                Number.isInteger(generation) &&
                generation >= 1 &&
                generation <= 7
                    ? store.getInitSegment(streamId, undefined, generation)
                    : null;
            res.setHeader('Cache-Control', 'no-store');
            if (data === null) {
                res.status(404).end();
                return;
            }
            res.setHeader('Content-Type', 'video/mp4');
            res.status(200).send(data);
            return;
        }

        // init セグメント: stream{id}[-role]-init.mp4
        const initMatch = /^stream(\d+)(v|a0|a1)?-init\.mp4$/.exec(filename);
        if (initMatch !== null) {
            const role = initMatch[2] as 'v' | 'a0' | 'a1' | undefined;
            const data = store.getInitSegment(parseInt(initMatch[1], 10), role);
            if (data === null) {
                next();

                return;
            }

            res.setHeader('Content-Type', 'video/mp4');
            res.setHeader('Cache-Control', 'no-store');
            res.status(200).send(data);

            return;
        }

        // パート (LL-HLS): stream{id}[-role]-{seq}.{index}.part.m4s
        // まだ生成されていないパート (#EXT-X-PRELOAD-HINT で先行要求されたもの) は生成を待って返す
        const partMatch = /^stream(\d+)(v|a0|a1)?-(\d+)\.(\d+)\.part\.m4s$/.exec(filename);
        if (partMatch !== null) {
            const streamId = parseInt(partMatch[1], 10);
            const role = partMatch[2] as 'v' | 'a0' | 'a1' | undefined;
            if (store.has(streamId, role) === false) {
                next();

                return;
            }

            const data = await store.getPart(streamId, parseInt(partMatch[3], 10), parseInt(partMatch[4], 10), role);
            if (data === null) {
                // 破棄済み or 生成されなかったパート
                this.log.system.debug(
                    `in-memory HLS part unavailable: stream=${streamId}${role ?? ''} seq=${parseInt(partMatch[3], 10)} index=${parseInt(partMatch[4], 10)}`,
                );
                res.status(404).end();

                return;
            }

            res.setHeader('Content-Type', 'video/iso.segment');
            res.setHeader('Cache-Control', 'no-store');
            res.status(200).send(data);

            return;
        }

        // メディアセグメント: stream{id}[-role]-{seq}.m4s
        const segmentMatch = /^stream(\d+)(v|a0|a1)?-(\d+)\.m4s$/.exec(filename);
        if (segmentMatch !== null) {
            const streamId = parseInt(segmentMatch[1], 10);
            const role = segmentMatch[2] as 'v' | 'a0' | 'a1' | undefined;
            if (store.has(streamId, role) === false) {
                next();

                return;
            }

            const seq = parseInt(segmentMatch[3], 10);
            const paced = store.peekPacedSegment?.(streamId, seq, role);
            const data = paced ? paced.data : store.getSegment(streamId, seq, role);
            if (data === null) {
                // 破棄済み or 未生成のセグメント
                this.log.system.debug(
                    `in-memory HLS segment unavailable: stream=${streamId}${role ?? ''} seq=${parseInt(segmentMatch[3], 10)}`,
                );
                res.status(404).end();

                return;
            }

            res.setHeader('Content-Type', 'video/iso.segment');
            res.setHeader('Cache-Control', 'no-store');
            if (paced && req.method === 'HEAD') {
                res.setHeader('Content-Length', String(data.length));
                res.status(200).end();
                return;
            }
            if (paced && req.method === 'GET') {
                // Node 'finish' confirms handoff to transport, not delivery/playback at the remote device.
                // HEAD, conditional non-200 and interrupted responses do not advance this writer.
                const closed = (): void => {
                    res.removeListener('finish', finished);
                };
                const finished = (): void => {
                    res.removeListener('close', closed);
                    if (res.writableFinished && res.statusCode === 200) paced.confirm();
                };
                res.once('close', closed);
                res.once('finish', finished);
            }
            res.status(200).send(data);

            return;
        }

        next();
    }

    /**
     * プレイリスト要求 (単一トラック / ロール別) の共通処理。
     * LL-HLS のブロッキングプレイリスト要求 (_HLS_msn / _HLS_part) にも対応する
     * @param req: Request
     * @param res: Response
     * @param streamId: number
     * @param role?: 'v' | 'a0' | 'a1'
     */
    private async respondInMemoryHLSPlaylist(
        req: Request,
        res: Response,
        streamId: number,
        role?: 'v' | 'a0' | 'a1',
        store: IHLSMemoryStoreModel = this.hlsMemoryStore,
    ): Promise<void> {
        const msn = this.parseHLSDeliveryQuery(req, '_HLS_msn');
        if (msn !== null && store.isPlaylistRequestTooOld(streamId, msn, role) === true) {
            this.log.system.debug(
                `in-memory HLS playlist request is too old: stream=${streamId}${role ?? ''} msn=${msn}`,
            );
            res.status(400).end();

            return;
        }

        const playlist =
            msn === null
                ? store.getPlaylist(streamId, role)
                : await store.waitForPlaylist(
                      streamId,
                      {
                          msn: msn,
                          part: this.parseHLSDeliveryQuery(req, '_HLS_part') ?? undefined,
                      },
                      role,
                  );

        if (playlist === null) {
            // ストリームは存在するがまだセグメントが揃っていない
            res.status(404).end();

            return;
        }

        res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
        res.setHeader('Cache-Control', 'no-store');
        res.status(200).send(playlist);
    }

    /**
     * LL-HLS の delivery directive (_HLS_msn / _HLS_part) を数値として取り出す
     * @param req: Request
     * @param name: string クエリ名
     * @return number | null 指定が無い・数値でない場合は null
     */
    private parseHLSDeliveryQuery(req: Request, name: string): number | null {
        const value = (req.query as Record<string, unknown>)[name];
        if (typeof value === 'number') {
            return isNaN(value) === true ? null : value;
        }
        if (typeof value !== 'string') {
            return null;
        }

        const parsed = parseInt(value, 10);

        return isNaN(parsed) === true ? null : parsed;
    }

    /** Express 5 で必要な配信ファイルの MIME を明示する。 */
    private getStaticOptions(): ServeStaticOptions {
        return {
            setHeaders: (res, filePath): void => {
                const mimeByExtension: Record<string, string> = {
                    '.ts': 'video/mp2t',
                    '.m4s': 'video/iso.segment',
                    '.m3u8': 'application/vnd.apple.mpegurl',
                    '.log': 'text/plain; charset=utf-8',
                };
                const mime = mimeByExtension[path.extname(filePath).toLowerCase()];
                if (typeof mime !== 'undefined') {
                    res.setHeader('Content-Type', mime);
                }
                const relativePath = path.relative(ServiceServer.CLIENT_DIR, filePath).replaceAll(path.sep, '/');
                if (relativePath === 'index.html') {
                    res.setHeader('Cache-Control', 'no-cache');
                } else if (relativePath.startsWith('assets/')) {
                    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
                }
            },
        };
    }

    /**
     * SwaggerUI の設定
     */
    private setSwaggerUI(): void {
        if (fs.existsSync(ServiceServer.SWAGGER_UI_DIST) === false) {
            return;
        }

        // replace url
        // issue: https://github.com/swagger-api/swagger-ui/issues/5710
        const pathToSwaggerUi: string = swaggerdist.getAbsoluteFSPath();
        const indexContent = fs
            .readFileSync(path.join(pathToSwaggerUi, 'swagger-initializer.js'))
            .toString()
            .replace('https://petstore.swagger.io/v2/swagger.json', this.createUrl('/api/docs'));

        this.app.get(this.createUrl('/api-docs/swagger-initializer.js'), (_req, res) => {
            res.send(indexContent);
        });

        // api doc
        this.app.use(this.createUrl('/api-docs'), express.static(ServiceServer.SWAGGER_UI_DIST));

        // リダイレクト設定
        this.app.get(this.createUrl('/api/debug'), (_req, res) => {
            return res.redirect(this.createUrl('/api-docs/?url=' + this.createUrl('/api/docs')));
        });
    }

    /**
     * upload 用のディレクトリを生成する
     */
    private createUploadDir(): void {
        // upload dir
        try {
            fs.statSync(this.config.uploadTempDir);
        } catch (e: any) {
            this.log.system.info(`mkdirp: ${this.config.uploadTempDir}`);
            mkdirp.sync(this.config.uploadTempDir);
        }
    }

    /**
     * ファイルを upload する
     * @param req
     * @param res
     * @param next
     */
    /**
     * キャプチャ画像の登録要求か (アップロード上限を小さくする対象)
     * @param requestPath: string
     * @return boolean
     */
    private static isCaptureUploadPath(requestPath: string): boolean {
        return /\/api\/captures\/?$/.test(requestPath);
    }

    private uploadFile(req: Request, res: Response, next: NextFunction): void {
        // uploade 生成
        let fileName = '';
        const storage = multer.diskStorage({
            destination: this.config.uploadTempDir,
            filename: (_req, file, cb) => {
                fileName =
                    file.fieldname +
                    '-' +
                    new Date().getTime().toString(16) +
                    Math.floor(100000 * Math.random()).toString(16);
                cb(null, fileName);
            },
        });

        // キャプチャ画像だけは小さな上限を付け、超過分をディスクへ書き切る前に打ち切る。
        // 録画ファイルのアップロード (数 GB の TS) も同じ経路を通るため全体には上限を付けない
        const limits = ServiceServer.isCaptureUploadPath(req.path) ? { fileSize: CAPTURE_MAX_BYTES } : undefined;
        multer({ storage: storage, defParamCharset: 'utf8', limits }).single('file')(req, res, async (err: unknown) => {
            if (err) {
                // エラー時はファイルを削除
                const filePath = path.join(this.config.uploadTempDir, fileName);
                try {
                    await FileUtil.unlink(filePath);
                    this.log.access.info(`delete upload file: ${filePath}`);
                } catch (err: any) {
                    this.log.access.error(`upload file delete error: ${filePath}`);
                    this.log.access.error(err.message);
                }
                return next(err instanceof Error ? err : new Error(String(err)));
            }

            // multipart/form-data では数値も文字列で届く。
            // 空文字や数値として解釈できない値を parseInt すると NaN になり、
            // OpenAPI の integer 検証で 400 になってしまう
            // (recordedId 省略時の「TS を解析して番組情報を自動作成する」経路が使えなくなる) ため、
            // 「未指定」としてキーごと削除する
            if (typeof req.body.recordedId === 'string') {
                const parsedRecordedId = parseInt(req.body.recordedId, 10);
                if (req.body.recordedId.trim().length === 0 || Number.isNaN(parsedRecordedId) === true) {
                    delete req.body.recordedId;
                } else {
                    req.body.recordedId = parsedRecordedId;
                }
            }

            // 空文字で届いた任意項目は「未指定」として扱う。
            // 特に localFilePath は空文字のままだと「サーバー上のファイル指定」とみなされ、
            // importDirs の検証に入って ImportDirsNotConfigured で失敗してしまう
            for (const optionalKey of ['localFilePath', 'subDirectory']) {
                if (typeof req.body[optionalKey] === 'string' && req.body[optionalKey].trim().length === 0) {
                    delete req.body[optionalKey];
                }
            }

            if (typeof req.file !== 'undefined' && typeof req.file.fieldname !== 'undefined') {
                req.body.file = req.file.filename;
            }

            return next();
        });
    }

    /**
     * サブディレクトリを付加した path を返す
     * @param url: string
     */
    private createUrl(urlStr: string): string {
        return typeof this.config.subDirectory === 'undefined' ? urlStr : urljoin(this.config.subDirectory, urlStr);
    }

    /**
     * 未解析の録画ファイルメタデータをバックグラウンドで順次解析する
     * @return Promise<void>
     */
    private async analyzeVideoFileMetadata(): Promise<void> {
        const videoApiModel = container.get<IVideoApiModel>('IVideoApiModel');

        try {
            const status = await videoApiModel.getMetadataStatus();
            if (status.unanalyzed === 0) {
                return;
            }
            this.log.system.info(`start video file metadata analysis: ${status.unanalyzed} files`);

            let analyzed = 0;
            let failed = 0;
            for (;;) {
                const result = await videoApiModel.analyzeAllMetadata(ServiceServer.VIDEO_METADATA_ANALYZE_CHUNK);
                analyzed += result.analyzed;
                failed += result.failed;

                // これ以上進まない (全件失敗 or 対象なし) 場合は打ち切る
                if (result.analyzed === 0 || result.remaining === 0) {
                    break;
                }
            }

            this.log.system.info(`video file metadata analysis done: analyzed ${analyzed}, failed ${failed}`);
        } catch (err: any) {
            this.log.system.error('video file metadata analysis error');
            this.log.system.error(err);
        }
    }

    /**
     * http server 起動
     */
    public stopListening(): void {
        this.listeners.close();
    }
    public async start(beforeServing?: () => Promise<void>): Promise<void> {
        const endpoints: { server: http.Server; port: number }[] = [];
        const sokcetioServers: http.Server[] = [];
        // Web API (express アプリ) を実際に配信しているサーバー。
        // データ放送用 WebSocket はこの上で upgrade を待ち受ける (socket.io 専用ポートとは別枠で管理する)
        const appServers: http.Server[] = [];

        // http
        if (typeof this.config.port !== 'undefined') {
            const socketioPort =
                typeof this.config.socketioPort !== 'undefined' ? this.config.socketioPort : this.config.port;

            const server = http.createServer(this.app);
            endpoints.push({ server, port: this.config.port });
            appServers.push(server);

            // socket.io
            // 専用ポートを指定していても Web API と同じ待ち受けでも受け付ける。
            // 同じサーバーが LAN 直アクセスとリバースプロキシ経由の両方で使われることがあり、
            // プロキシ経由のクライアントは専用ポートへ到達できないため
            sokcetioServers.push(server);
            if (socketioPort !== this.config.port) {
                const socketIOServer = http.createServer();
                endpoints.push({ server: socketIOServer, port: socketioPort });

                sokcetioServers.push(socketIOServer);
            }
        }

        // https
        if (typeof this.config.https !== 'undefined') {
            const option: https.ServerOptions = {
                key: fs.readFileSync(this.config.https.key),
                cert: fs.readFileSync(this.config.https.cert),
            };
            if (typeof this.config.https.ca !== 'undefined') {
                if (typeof this.config.https.ca === 'string') {
                    option.ca = fs.readFileSync(this.config.https.ca);
                } else {
                    option.ca = this.config.https.ca.map(f => {
                        return fs.readFileSync(f);
                    });
                }
                option.requestCert = true;
                option.rejectUnauthorized = true;
            }

            const httpsServer = https.createServer(option, this.app);
            endpoints.push({ server: httpsServer, port: this.config.https.port });
            appServers.push(httpsServer);

            // socket.io (http 側と同じく、専用ポートと Web API の両方で受け付ける)
            sokcetioServers.push(httpsServer);
            if (
                typeof this.config.https.socketioPort !== 'undefined' &&
                this.config.https.socketioPort !== this.config.https.port
            ) {
                const socketIOServer = https.createServer(option);
                sokcetioServers.push(socketIOServer);
                endpoints.push({ server: socketIOServer, port: this.config.https.socketioPort });
            }
        }

        this.socketIoManageModel.initialize(sokcetioServers);
        this.dataBroadcastingWebSocketServer.initialize(appServers);
        this.snsTimelineWebSocketServer.initialize(appServers);
        // Never widen a file-requested loopback restriction, including a dedicated Socket.IO port.
        const host = this.config.listenLoopbackOnly === true ? '127.0.0.1' : undefined;
        await this.listeners.open(
            endpoints.map(endpoint => ({ ...endpoint, host })),
            beforeServing,
        );
        for (const { server, port } of endpoints) {
            const protocol = server instanceof https.Server ? 'https' : 'http';
            this.log.system.info(`${protocol} server listening on ${port}`);
        }
        this.downloadShareHttp?.startMaintenance();
        // Its timer drains committed notification intents even if no HTTP request follows a restart.
        container.get<INotificationDispatcher>('INotificationDispatcher');
        // 過去の録画ファイルのメタデータをバックグラウンドで埋める
        void this.analyzeVideoFileMetadata();
    }
}

namespace ServiceServer {
    export const ROOT_DIR = path.join(__dirname, '..', '..', '..');
    export const API_YML = path.join(ServiceServer.ROOT_DIR, 'api.yml');
    export const PACKAGE_JSON = path.join(ServiceServer.ROOT_DIR, 'package.json');
    export const SWAGGER_UI_DIST = path.join(ServiceServer.ROOT_DIR, 'node_modules', 'swagger-ui-dist');
    export const API_DIR = path.join(__dirname, 'api');
    export const CLIENT_DIR = path.join(ROOT_DIR, 'client', 'dist');
}

export default ServiceServer;
