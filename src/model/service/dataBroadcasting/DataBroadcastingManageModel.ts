import { randomUUID } from 'crypto';
import * as fs from 'fs';
import type internal from 'stream';
import type WebSocket from 'ws';
import { inject, injectable, optional } from 'inversify';
import IChannelDB from '../../db/IChannelDB';
import IRecordedDB from '../../db/IRecordedDB';
import IVideoFileDB from '../../db/IVideoFileDB';
import IConfigFile from '../../IConfigFile';
import IConfiguration from '../../IConfiguration';
import ILogger from '../../ILogger';
import ILoggerModel from '../../ILoggerModel';
import IMirakurunClientModel from '../../IMirakurunClientModel';
import IBackendRouter from '../../backend/IBackendRouter';
import IVideoUtil from '../../api/video/IVideoUtil';
import IDataBroadcastingManageModel, { DataBroadcastingParam } from './IDataBroadcastingManageModel';
import { loadDecodeTS, ResponseMessage } from './webBml';
import { acquireRecordingReference } from '../RecordingReferenceScope';

interface DataBroadcastingStream {
    id: string;
    ws: WebSocket;
    // 元データ (mirakurun のライブストリーム or 録画ファイルの ReadStream)
    readStream: internal.Readable;
    // decodeTS の出力先 (下流を持たない Transform)
    tsStream: internal.Transform;
    closed: boolean;
}

@injectable()
export default class DataBroadcastingManageModel implements IDataBroadcastingManageModel {
    // 既定の同時ストリーム数上限 (config.yml の dataBroadcasting.maxStreams で上書き可能)
    private static readonly DEFAULT_MAX_STREAMS = 4;
    // ws.bufferedAmount がこの値を超えている間は高頻度メッセージ (pcr / currentTime 等) を間引く
    private static readonly BACKPRESSURE_DROP_THRESHOLD = 8 * 1024 * 1024;
    // 間引いても解消しない場合にストリームを強制的に切断する閾値
    private static readonly BACKPRESSURE_CLOSE_THRESHOLD = 32 * 1024 * 1024;
    // moduleDownloaded は BML コンテンツそのものであり間引くと表示が壊れるため常に送る
    private static readonly ALWAYS_SEND_TYPES: ReadonlySet<ResponseMessage['type']> = new Set(['moduleDownloaded']);

    private log: ILogger;
    private config: IConfigFile;
    private channelDB: IChannelDB;
    private backendRouter: IBackendRouter;
    private videoUtil: IVideoUtil;
    private recordedDB?: IRecordedDB;
    private videoFileDB?: IVideoFileDB;
    private startingCount = 0;
    private streams: Map<string, DataBroadcastingStream> = new Map();

    constructor(
        @inject('ILoggerModel') logger: ILoggerModel,
        @inject('IConfiguration') configuration: IConfiguration,
        @inject('IChannelDB') channelDB: IChannelDB,
        @inject('IMirakurunClientModel') _mirakurunClientModel: IMirakurunClientModel,
        @inject('IVideoUtil') videoUtil: IVideoUtil,
        @inject('IBackendRouter') backendRouter: IBackendRouter,
        @inject('IRecordedDB') @optional() recordedDB?: IRecordedDB,
        @inject('IVideoFileDB') @optional() videoFileDB?: IVideoFileDB,
    ) {
        this.log = logger.getLogger();
        this.config = configuration.getConfig();
        this.channelDB = channelDB;
        this.backendRouter = backendRouter;
        this.videoUtil = videoUtil;
        this.recordedDB = recordedDB;
        this.videoFileDB = videoFileDB;
    }

    /**
     * WebSocket 1 本に対してデータ放送ストリームを開始する。
     * ライブ / 録画済みのどちらの元データも decodeTS (web-bml) へ流し込み、
     * デコード結果 (カルーセルのモジュール等) を WebSocket 経由で JSON として送る
     * @param ws: WebSocket
     * @param param: DataBroadcastingParam
     * @return Promise<void>
     */
    public async start(ws: WebSocket, param: DataBroadcastingParam): Promise<void> {
        if (ws.readyState !== ws.OPEN || !this.reserveSlot(ws)) return;

        const id = randomUUID();
        let readStream: internal.Readable | undefined;
        let entry: DataBroadcastingStream | null = null;
        let disconnected = false;
        const onClose = (): void => {
            disconnected = true;
            if (entry !== null) this.close(entry);
        };
        ws.once('close', onClose);
        ws.on('error', err => {
            this.log.system.error(`DataBroadcastingManageModel: ws error: ${id}`);
            this.log.system.error(err);
            onClose();
            if (entry === null && ws.readyState === ws.OPEN) ws.close(1011);
        });

        try {
            readStream = await this.createSourceStream(param);
            if (disconnected || ws.readyState !== ws.OPEN) {
                readStream.destroy();
                return;
            }

            const demultiplexServiceId =
                param.demultiplexServiceId ??
                (param.type === 'epgStationRecorded'
                    ? await this.resolveRecordedServiceId(param.videoFileId)
                    : undefined);
            const tsStream = loadDecodeTS()({
                sendCallback: msg => {
                    if (entry !== null) this.send(entry, msg);
                },
                serviceId: demultiplexServiceId,
                parsePES: false,
            });
            const stream = { id, ws, readStream, tsStream, closed: false };
            entry = stream;
            this.streams.set(id, stream);
            const onStreamError = (err: Error): void => {
                this.log.system.error(`DataBroadcastingManageModel: stream error: ${id}`);
                this.log.system.error(err);
                this.close(stream);
            };
            readStream.on('error', onStreamError);
            readStream.once('close', () => this.close(stream));
            tsStream.on('error', onStreamError);
            readStream.pause();
            readStream.pipe(tsStream);
            // 下流を持たない Transform 側を流し、内部バッファの詰まりを防ぐ。
            tsStream.resume();
        } catch (error) {
            this.log.system.error('DataBroadcastingManageModel: failed to initialize stream');
            this.log.system.error(error);
            if (entry !== null) this.close(entry);
            else readStream?.destroy();
            if (!disconnected && ws.readyState === ws.OPEN) {
                this.sendError(ws, 'DataBroadcastingSourceError');
                ws.close(1011);
            }
        } finally {
            this.startingCount -= 1;
            if (entry === null) ws.off('close', onClose);
        }
    }

    /**
     * param に応じて元データの ReadStream を作る
     * @param param: DataBroadcastingParam
     * @return Promise<internal.Readable>
     */
    private async createSourceStream(param: DataBroadcastingParam): Promise<internal.Readable> {
        if (param.type === 'epgStationLive') {
            const channel = await this.channelDB.findId(param.channelId);
            if (channel === null) {
                throw new Error(`ChannelIsNotFound: ${param.channelId}`);
            }

            return await this.backendRouter.selectForStream(channel.id, 'data-broadcasting')[0].getServiceStream({
                channelId: channel.id,
                priority: this.config.streamingPriority,
                decode: true,
                purpose: 'data-broadcasting',
            });
        }

        const release = await acquireRecordingReference(param.videoFileId);
        try {
            const filePath = await this.videoUtil.getFullFilePathFromId(param.videoFileId);
            if (filePath === null) throw new Error(`VideoFileIsNotFound: ${param.videoFileId}`);
            const stream = fs.createReadStream(filePath, { start: param.seek ?? 0 });
            stream.once('close', () => {
                void release().catch(err => this.log.system.error(err));
            });
            // start()がlistenerを取り付ける前にopenが失敗しても未処理errorにしない。
            stream.on('error', err => this.log.system.error(err));
            return stream;
        } catch (err) {
            await release().catch(releaseErr => this.log.system.error(releaseErr));
            throw err;
        }
    }

    /** 全サービス録画のデータ放送は、指定が無い場合に予約時の本編サービスを選ぶ。 */
    private async resolveRecordedServiceId(videoFileId: number): Promise<number | undefined> {
        if (this.videoFileDB === undefined || this.recordedDB === undefined) return undefined;
        const video = await this.videoFileDB.findId(videoFileId);
        if (video === null) return undefined;
        const recorded = await this.recordedDB.findId(video.recordedId);
        if (video.type !== 'ts' || recorded?.recordAllServices !== true) return undefined;
        const serviceId = recorded.recordedServiceId;
        if (Number.isSafeInteger(serviceId) && serviceId !== null && serviceId >= 0 && serviceId <= 0xffff) {
            return serviceId;
        }
        throw new Error('RecordedMainServiceIdIsNotFound');
    }

    /**
     * ソースの取得を始める前に枠を確保する。稼働中の最古の接続を優先して閉じる。
     * 準備中の要求だけで満席なら、次の要求でソースを追加取得しない。
     */
    private reserveSlot(ws: WebSocket): boolean {
        const maxStreams = this.config.dataBroadcasting?.maxStreams ?? DataBroadcastingManageModel.DEFAULT_MAX_STREAMS;
        const limitMessage = 'The maximum number of streams has been exceeded.';
        if (this.streams.size + this.startingCount >= maxStreams) {
            const oldest = this.streams.values().next().value;
            if (oldest === undefined) {
                this.sendError(ws, limitMessage);
                ws.close(4000);
                return false;
            }
            this.log.system.warn(
                `DataBroadcastingManageModel: max streams (${maxStreams}) exceeded. closing oldest: ${oldest.id}`,
            );
            this.sendError(oldest.ws, limitMessage);
            this.close(oldest);
        }
        this.startingCount += 1;
        return true;
    }

    /**
     * WebSocket へメッセージを送る。backpressure が大きい場合は間引き、
     * さらに大きい場合はストリームごと切断する
     * @param entry: DataBroadcastingStream
     * @param msg: ResponseMessage
     */
    private send(entry: DataBroadcastingStream, msg: ResponseMessage): void {
        if (entry.closed === true || entry.ws.readyState !== entry.ws.OPEN) {
            return;
        }

        const bufferedAmount = entry.ws.bufferedAmount;
        if (bufferedAmount > DataBroadcastingManageModel.BACKPRESSURE_CLOSE_THRESHOLD) {
            this.log.system.error(
                `DataBroadcastingManageModel: backpressure exceeded close threshold. closing: ${entry.id}`,
            );
            this.close(entry);

            return;
        }

        if (
            bufferedAmount > DataBroadcastingManageModel.BACKPRESSURE_DROP_THRESHOLD &&
            DataBroadcastingManageModel.ALWAYS_SEND_TYPES.has(msg.type) === false
        ) {
            return;
        }

        try {
            entry.ws.send(JSON.stringify(msg));
        } catch (err: any) {
            this.log.system.error(`DataBroadcastingManageModel: ws send error: ${entry.id}`);
            this.log.system.error(err);
            this.close(entry);
        }
    }

    /**
     * WebSocket へエラーメッセージを送る
     * @param ws: WebSocket
     * @param message: string
     */
    private sendError(ws: WebSocket, message: string): void {
        if (ws.readyState !== ws.OPEN) {
            return;
        }

        try {
            ws.send(JSON.stringify({ type: 'error', message } as ResponseMessage));
        } catch (err: any) {
            this.log.system.error('DataBroadcastingManageModel: failed to send error message');
            this.log.system.error(err);
        }
    }

    /**
     * ストリームを閉じて後始末する
     * @param entry: DataBroadcastingStream
     */
    private close(entry: DataBroadcastingStream): void {
        if (this.streams.has(entry.id) === false || entry.closed === true) {
            return;
        }
        entry.closed = true;
        this.streams.delete(entry.id);

        entry.readStream.unpipe();
        entry.readStream.destroy();
        entry.tsStream.unpipe();
        entry.tsStream.destroy();

        if (entry.ws.readyState === entry.ws.OPEN || entry.ws.readyState === entry.ws.CONNECTING) {
            entry.ws.close(4000);
        }
    }
}
