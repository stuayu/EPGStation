import { EventEmitter } from 'node:events';
import type * as http from 'node:http';
import { PassThrough, Readable } from 'node:stream';
import { inject, injectable } from 'inversify';
import IDlnaApiModel from '../../api/dlna/IDlnaApiModel';
import IDlnaDtcpFeed from './IDlnaDtcpFeed';
import IDlnaPlaybackProxy from './IDlnaPlaybackProxy';
import TsPacketNormalizer from '../../../util/TsPacketNormalizer';
import TsServiceFilter from '../../../util/TsServiceFilter';
import { ExternalStreamSource, IExternalStreamSourceFactory } from './IExternalStreamSource';

/**
 * 利用者への応答 (http.ServerResponse) の代わりに、受け取ったデータを Readable として取り出す受け皿。
 * DTCP-IP の中継 (IDlnaDtcpFeed) と HTTP の中継 (IDlnaPlaybackProxy) は応答へ書き込む作りのため、
 * 同じ経路を再利用できるよう、それらが使う最小限の ServerResponse の面だけを備える。
 * 上流が失敗して 400 以上で終わったとき、データが 1 バイトも無ければ Readable を error で閉じる。
 */
export class ResponseSink extends EventEmitter {
    public statusCode = 200;
    public readonly output: PassThrough;
    private headersWritten = false;
    private ended = false;

    public constructor(highWaterMark = 4 * 1024 * 1024) {
        super();
        this.output = new PassThrough({ highWaterMark });
        this.output.on('drain', () => this.emit('drain'));
        this.output.on('close', () => this.emit('close'));
    }

    public get headersSent(): boolean {
        return this.headersWritten;
    }

    public get destroyed(): boolean {
        return this.output.destroyed;
    }

    public get writableNeedDrain(): boolean {
        return this.output.writableNeedDrain;
    }

    public setHeader(): this {
        return this;
    }

    public write(chunk: Buffer | Uint8Array | string): boolean {
        this.headersWritten = true;
        return this.output.write(chunk);
    }

    public end(): this {
        if (this.ended) return this;
        this.ended = true;
        if (this.statusCode >= 400 && !this.headersWritten) {
            this.output.destroy(new Error(`ExternalSourceStatus${this.statusCode}`));
        } else {
            this.output.end();
        }
        return this;
    }

    public destroy(error?: Error): this {
        this.ended = true;
        this.output.destroy(error);
        return this;
    }

    /** 中継側へ渡すときの型 */
    public asResponse(): http.ServerResponse {
        return this as unknown as http.ServerResponse;
    }
}

/** 利用者の要求の代わり。中継は method・Range・aborted だけを見る */
class SourceRequest extends EventEmitter {
    public readonly method = 'GET';
    public readonly headers: http.IncomingHttpHeaders = {};
    public aborted = false;

    public asRequest(): http.IncomingMessage {
        return this as unknown as http.IncomingMessage;
    }
}

/**
 * 外部録画をエンコードの入力として開く (Service 側)。
 * 既存の再生の経路 (DTCP-IP の復号中継、HTTP 中継) をそのまま使い、応答の代わりに Readable へ流す。
 */
@injectable()
export default class DlnaExternalStreamSourceFactory implements IExternalStreamSourceFactory {
    public constructor(
        @inject('IDlnaApiModel') private readonly api: IDlnaApiModel,
        @inject('IDlnaDtcpFeed') private readonly feed: IDlnaDtcpFeed,
        @inject('IDlnaPlaybackProxy') private readonly proxy: IDlnaPlaybackProxy,
    ) {}

    public async create(
        deviceId: number,
        itemId: number,
        resourceIndex: number,
        serviceId: number | null = null,
    ): Promise<ExternalStreamSource> {
        const resource = await this.api.getPlaybackResource(deviceId, itemId, resourceIndex);
        if (resource.status === 'notFound') throw new Error('ExternalSourceNotFound');
        if (resource.status === 'conflict') throw new Error('ExternalSourceUnavailable');
        if (resource.status === 'unavailable') throw new Error('ExternalSourceBadGateway');

        // 長さと時間シーク対応は再生可否の応答から取る (版の番号で引く)
        let durationSec: number | null = null;
        let supportsTimeSeek = false;
        try {
            const availability = await this.api.getPlaybackAvailability(deviceId, itemId);
            const info = availability.resources.find(item => item.index === resourceIndex);
            if (info !== undefined) {
                durationSec =
                    typeof info.durationMs === 'number' && info.durationMs > 0 ? info.durationMs / 1000 : null;
                supportsTimeSeek = info.supportsTimeSeek === true;
            }
        } catch {
            // 長さが分からなくても配信は始められる
        }

        const dtcp = resource.status === 'dtcp' ? resource : null;
        const plain = resource.status === 'ok' ? resource : null;
        const isProtected = dtcp !== null;
        const open = async (startMs: number | null): Promise<Readable> => {
            const sink = new ResponseSink();
            const req = new SourceRequest();
            // 配信が終わって Readable が閉じたら、機器への接続を止めるため中継側へ切断を伝える (sink の 'close' で伝わる)
            if (dtcp !== null) {
                const timeRange = startMs !== null && startMs > 0 ? { startMs, endMs: null } : null;
                void this.feed
                    .serve(req.asRequest(), sink.asResponse(), {
                        deviceId,
                        itemId,
                        resourceIndex: dtcp.resourceIndex,
                        mimeType: dtcp.mimeType,
                        timeRange,
                    })
                    .catch(() => sink.destroy(new Error('ExternalSourceFailed')));
            } else if (plain !== null) {
                void this.proxy
                    .stream(req.asRequest(), sink.asResponse(), plain.url, plain.location)
                    .catch(() => sink.destroy(new Error('ExternalSourceFailed')));
            } else {
                sink.destroy(new Error('ExternalSourceUnavailable'));
            }
            sink.output.once('close', () => {
                req.aborted = true;
                req.emit('aborted');
            });

            // 機器が 192 バイト (BDAV) で送ってきても、後段 (ARIB 字幕の変換・エンコーダ) へは 188 バイトで渡す。
            // 後段が閉じたら機器への接続も閉じる
            const normalizer = new TsPacketNormalizer();
            sink.output.once('error', error => normalizer.destroy(error));
            normalizer.once('close', () => sink.output.destroy());
            sink.output.pipe(normalizer);

            if (serviceId === null || serviceId <= 0) return normalizer;

            // 全サービスの録画から、指定のサービスだけを残す
            const filter = new TsServiceFilter(serviceId);
            normalizer.once('error', error => filter.destroy(error));
            filter.once('close', () => normalizer.destroy());
            normalizer.pipe(filter);

            return filter;
        };

        return { open, durationSec, supportsTimeSeek, isProtected };
    }
}
