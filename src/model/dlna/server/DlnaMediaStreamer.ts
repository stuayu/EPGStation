import DlnaLiveStreamer, { DlnaLiveSiFormat } from './DlnaLiveStreamer';
import * as fs from 'fs';
import * as http from 'http';
import { Readable } from 'stream';
import IDlnaLibrary from './IDlnaLibrary';
import DlnaStreamLimiter from './DlnaStreamLimiter';
import { parseByteRangeHeader } from '../../../util/HttpRangeUtil';
import { dlnaMimeTypeForPath } from './DlnaMediaType';
import { createTtsLayout, mapTtsRange, TtsTransform } from './DlnaTtsFile';

/** 録画を 192 バイトの TS として返すときの MIME と、REGZA が一覧に出す条件 (DLNA.ORG_PN) */
export const DLNA_RECORDED_TTS_MIME = 'video/vnd.dlna.mpeg-tts';
export const DLNA_RECORDED_TTS_FEATURES =
    'DLNA.ORG_PN=MPEG_TS_JP_T;DLNA.ORG_OP=01;DLNA.ORG_CI=0;DLNA.ORG_FLAGS=01700000000000000000000000000000';

/** ファイル読み出しの差し替え口 (テスト用) */
export interface DlnaFileSystem {
    stat(filePath: string): Promise<{ size: number; isFile(): boolean }>;
    createReadStream(filePath: string, options?: { start: number; end: number }): Readable;
}

export interface DlnaMediaStreamerOptions {
    library: IDlnaLibrary;
    limiter: DlnaStreamLimiter;
    fileSystem?: DlnaFileSystem;
    /** ライブの TS に、覚えた番組情報・局名・ロゴ・時刻の表を差し込む (既定 true) */
    liveSi?: boolean;
    /** 覚えた表の保存先 (省略時は保存しない) */
    siCachePath?: string;
    /** 配信する SI を 1 サービスだけの TS の形に整える (既定 true) */
    liveSiNormalize?: boolean;
    /** 配信する SI の形 (既定 sit) */
    liveSiFormat?: DlnaLiveSiFormat;
}

const DEFAULT_FILE_SYSTEM: DlnaFileSystem = {
    stat: filePath => fs.promises.stat(filePath),
    createReadStream: (filePath, options) => fs.createReadStream(filePath, options),
};

/**
 * 録画 (/media/{id}) とサムネイル (/thumb/{id}) を返す。
 * Range は parseByteRangeHeader で検証して 200 / 206 / 416 を返し、切断時は読み出しを止める
 */
export default class DlnaMediaStreamer {
    public readonly live: DlnaLiveStreamer;
    private readonly library: IDlnaLibrary;
    private readonly limiter: DlnaStreamLimiter;
    private readonly fileSystem: DlnaFileSystem;

    /**
     * @param options: DlnaMediaStreamerOptions
     */
    constructor(options: DlnaMediaStreamerOptions) {
        this.library = options.library;
        this.live = new DlnaLiveStreamer(
            options.library,
            options.limiter,
            options.liveSi ?? true,
            options.siCachePath,
            options.liveSiNormalize ?? true,
            options.liveSiFormat ?? 'sit',
        );
        this.limiter = options.limiter;
        this.fileSystem = options.fileSystem ?? DEFAULT_FILE_SYSTEM;
    }

    /**
     * 録画を返す。公開対象外・実ファイル無しは 404、同時配信の上限超過は 503
     * @param req: http.IncomingMessage
     * @param res: http.ServerResponse
     * @param videoFileId: number
     * @param tts: true なら 188 バイトの TS を 192 バイト (タイムスタンプ付き) にして返す。MP4 は 404
     * @return Promise<void>
     */
    public async serveMedia(
        req: http.IncomingMessage,
        res: http.ServerResponse,
        videoFileId: number,
        tts = false,
    ): Promise<void> {
        const item = await this.library.findItem(videoFileId);
        if (item === null) {
            return sendText(res, 404, 'Not Found');
        }

        if (tts && dlnaMimeTypeForPath(item.filePath) === 'video/mp4') {
            return sendText(res, 404, 'Not Found');
        }

        const release = this.limiter.tryAcquire();
        if (release === null) {
            return sendText(res, 503, 'Too many streams');
        }
        // 録画を調べている間に切断されていると close は二度と来ない。枠を取ったまま戻らなくなるので先に見る
        if (res.destroyed === true || res.closed === true) {
            release();
            return;
        }
        res.on('close', release);

        let size: number;
        try {
            const stat = await this.fileSystem.stat(item.filePath);
            if (stat.isFile() === false) {
                return sendText(res, 404, 'Not Found');
            }
            size = stat.size;
        } catch {
            return sendText(res, 404, 'Not Found');
        }

        const layout = tts ? createTtsLayout(size, item.durationMs) : null;
        if (layout !== null) size = layout.virtualSize;
        if (size === 0) {
            return sendText(res, 404, 'Not Found');
        }

        res.setHeader('Content-Type', layout === null ? dlnaMimeTypeForPath(item.filePath) : DLNA_RECORDED_TTS_MIME);
        res.setHeader('Accept-Ranges', 'bytes');
        res.setHeader('transferMode.dlna.org', 'Streaming');
        res.setHeader(
            'contentFeatures.dlna.org',
            layout === null ? 'DLNA.ORG_OP=01;DLNA.ORG_CI=0' : DLNA_RECORDED_TTS_FEATURES,
        );

        const range = parseByteRangeHeader(req.method === 'GET' ? req.headers.range : undefined, size);
        const headOnly = req.method === 'HEAD';

        if (range.kind === 'unsatisfiable') {
            res.setHeader('Content-Range', `bytes */${size}`);
            res.setHeader('Content-Length', 0);
            res.statusCode = 416;
            res.end();
            return;
        }

        if (range.kind === 'none') {
            res.setHeader('Content-Length', size);
            res.statusCode = 200;
            if (headOnly) {
                res.end();
                return;
            }
            return layout === null
                ? this.pipeFile(res, item.filePath, undefined)
                : this.pipeTts(res, item.filePath, layout, 0, size - 1);
        }

        const { start, end } = range.range;
        res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`);
        res.setHeader('Content-Length', end - start + 1);
        res.statusCode = 206;
        return layout === null
            ? this.pipeFile(res, item.filePath, { start, end })
            : this.pipeTts(res, item.filePath, layout, start, end);
    }

    /**
     * 録画 (188 バイトの TS) を 192 バイトにして流す。virtualStart..virtualEnd は変換後のバイト範囲 (両端を含む)
     */
    private pipeTts(
        res: http.ServerResponse,
        filePath: string,
        layout: { sourceSize: number; virtualSize: number; bitrate: number },
        virtualStart: number,
        virtualEnd: number,
    ): void {
        if (res.destroyed === true || res.closed === true) return;
        const mapped = mapTtsRange(virtualStart, virtualEnd);
        const stream = this.fileSystem.createReadStream(filePath, { start: mapped.start, end: mapped.end });
        const converter = new TtsTransform(layout.bitrate, mapped);
        const destroy = (): void => {
            stream.destroy();
            converter.destroy();
        };
        res.on('close', destroy);
        const fail = (): void => {
            destroy();
            if (res.headersSent) res.destroy();
            else sendText(res, 500, 'Read error');
        };
        stream.on('error', fail);
        converter.on('error', fail);
        stream.pipe(converter).pipe(res);
    }

    /**
     * サムネイルを返す。公開対象の録画に属さないものは 404
     * @param res: http.ServerResponse
     * @param thumbnailId: number
     * @param headOnly: boolean
     * @return Promise<void>
     */
    public async serveThumbnail(res: http.ServerResponse, thumbnailId: number, headOnly: boolean): Promise<void> {
        const thumbnail = await this.library.findThumbnail(thumbnailId);
        if (thumbnail === null) {
            return sendText(res, 404, 'Not Found');
        }

        try {
            const stat = await this.fileSystem.stat(thumbnail.filePath);
            if (stat.isFile() === false) return sendText(res, 404, 'Not Found');
            res.setHeader('Content-Type', thumbnail.contentType);
            res.setHeader('Content-Length', stat.size);
            res.statusCode = 200;
        } catch {
            return sendText(res, 404, 'Not Found');
        }

        if (headOnly) {
            res.end();
            return;
        }
        return this.pipeFile(res, thumbnail.filePath, undefined);
    }

    /**
     * ファイルを流す。レスポンスが閉じたら読み出しを destroy する (fd とタイマーを残さない)
     * @param res: http.ServerResponse
     * @param filePath: string
     * @param range: { start, end } | undefined
     */
    private pipeFile(
        res: http.ServerResponse,
        filePath: string,
        range: { start: number; end: number } | undefined,
    ): void {
        if (res.destroyed === true || res.closed === true) return;
        const stream = this.fileSystem.createReadStream(filePath, range);
        const destroy = (): void => {
            stream.destroy();
        };
        res.on('close', destroy);
        stream.on('error', () => {
            if (res.headersSent) res.destroy();
            else sendText(res, 500, 'Read error');
        });
        stream.pipe(res);
    }
}

/**
 * 短い本文のテキスト応答
 * @param res: http.ServerResponse
 * @param status: number
 * @param message: string
 */
const sendText = (res: http.ServerResponse, status: number, message: string): void => {
    if (res.headersSent) {
        res.end();
        return;
    }
    res.statusCode = status;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.end(message);
};
