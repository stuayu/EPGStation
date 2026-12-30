import * as express from 'express';
import * as fs from 'fs';
import * as path from 'path';
import * as apid from '../../../api';
import { parseByteRangeHeader } from '../../util/HttpRangeUtil';
import IPlayList from '../api/IPlayList';

/**
 * セッション Cookie の Path。subDirectory 運用時にその配下だけへ送るようにする
 * @param configuration: IConfiguration
 * @return string
 */
export const getCookiePath = (configuration: { getConfig(): { subDirectory?: string } }): string => {
    const sub = configuration.getConfig().subDirectory;
    if (typeof sub !== 'string' || sub === '') return '/';
    return sub.startsWith('/') ? sub : `/${sub}`;
};

export const getErrorMessage = (error: unknown): string => {
    return error instanceof Error ? error.message : String(error);
};

export const parseRequestParamInt = (value: string | string[], name: string): number => {
    if (Array.isArray(value)) {
        throw new Error(`Invalid route parameter: ${name}`);
    }

    if (!/^-?\d+$/.test(value)) {
        throw new Error(`Invalid route parameter: ${name}`);
    }

    const parsed = Number.parseInt(value, 10);
    if (!Number.isSafeInteger(parsed)) {
        throw new Error(`Route parameter is outside the safe integer range: ${name}`);
    }

    return parsed;
};

export interface StreamModeOrProfile {
    mode?: number;
    profile?: string;
    // 再生する音声トラック ('main' | 'sub' | 音声 ES のインデックス文字列)
    audioTrack?: string;
}

/**
 * ストリーミング系 API の `mode` (旧形式 index) / `profile` (新形式 id) クエリパラメータを解決する
 * どちらも未指定の場合は 400 応答を返し null を返す
 * @param req: express.Request
 * @param res: express.Response
 * @return StreamModeOrProfile | null
 */
export const parseStreamModeOrProfile = (req: express.Request, res: express.Response): StreamModeOrProfile | null => {
    const rawProfile = req.query.profile;
    const profile = typeof rawProfile === 'string' && rawProfile.length > 0 ? rawProfile : undefined;

    // express-openapi は apiDoc の parameter schema (integer) に基づいてクエリを型変換 (coercion) するため、
    // 通常 req.query.mode は number として渡ってくる (ServiceServer.initOpenApi の Express 5 対策参照)。
    // coercion を経ないリクエストに備えて string も受け付ける。
    const rawMode = req.query.mode;
    let mode: number | undefined;
    if (typeof rawMode === 'number') {
        mode = rawMode;
    } else if (typeof rawMode === 'string' && rawMode.length > 0) {
        mode = parseInt(rawMode, 10);
    }

    if (typeof profile === 'undefined' && (typeof mode === 'undefined' || Number.isNaN(mode))) {
        responseError(res, {
            code: 400,
            message: 'mode or profile is required',
        });

        return null;
    }

    // audioTrack は 'main' / 'sub' / 音声 ES のインデックス文字列。
    // クライアントが数値だけを送ってきた場合に備えて数値も受け付ける
    const rawAudioTrack: unknown = req.query.audioTrack;
    let audioTrack: string | undefined;
    if (typeof rawAudioTrack === 'string' && rawAudioTrack.length > 0) {
        audioTrack = rawAudioTrack;
    } else if (typeof rawAudioTrack === 'number') {
        audioTrack = rawAudioTrack.toString(10);
    }

    return {
        mode: typeof mode === 'number' && !Number.isNaN(mode) ? mode : undefined,
        profile: profile,
        audioTrack: audioTrack,
    };
};

export interface AudioOnlyQuery {
    audioTrack: string | undefined;
    bitrate: apid.AudioOnlyBitrate | undefined;
}

const AUDIO_ONLY_BITRATES: readonly number[] = [64, 96, 128, 192];
const AUDIO_TRACK_PATTERN = /^(main|sub|[0-9]+)$/u;

/**
 * 音声専用 (AAC) 配信の `audioTrack` / `bitrate` クエリを検証する
 * 不正な値の場合は 400 応答を返し null を返す
 * @param req: express.Request
 * @param res: express.Response
 * @return AudioOnlyQuery | null
 */
export const parseAudioOnlyQuery = (req: express.Request, res: express.Response): AudioOnlyQuery | null => {
    const rawTrack: unknown = req.query.audioTrack;
    const audioTrack = typeof rawTrack === 'number' ? String(rawTrack) : rawTrack;

    const rawBitrate: unknown = req.query.bitrate;
    const isNumericString = typeof rawBitrate === 'string' && rawBitrate !== '';
    const bitrate = isNumericString ? Number(rawBitrate) : rawBitrate;

    const isInvalidAudioTrack =
        typeof audioTrack !== 'undefined' && (typeof audioTrack !== 'string' || !AUDIO_TRACK_PATTERN.test(audioTrack));
    const isInvalidBitrate = typeof bitrate !== 'undefined' && !AUDIO_ONLY_BITRATES.includes(bitrate as number);
    if (isInvalidAudioTrack || isInvalidBitrate) {
        responseError(res, { code: 400, message: 'Invalid audioTrack or bitrate' });
        return null;
    }

    return {
        audioTrack: audioTrack as string | undefined,
        bitrate: bitrate as apid.AudioOnlyBitrate | undefined,
    };
};

export interface IError {
    readonly code: number;
    readonly message: string;
    errors?: string;
}

export const responseError = (res: express.Response, reason: IError): express.Response => {
    const error: IError = {
        code: reason.code,
        message: reason.message,
    };

    res.status(reason.code);
    res.json(error);

    return res;
};

export const responseServerError = (res: express.Response, err?: string): express.Response => {
    const error: IError = {
        code: 500,
        message: 'Internal Server Error',
    };

    if (typeof err !== 'undefined') {
        error.errors = err;
    }

    res.status(error.code);
    res.json(error);

    return res;
};

/**
 * ストリーム開始系 API のエラー応答を行う
 * エンコードプロセスの枠不足 ('EncodeProcessManageModelCreateError') が原因の場合は
 * 503 Service Unavailable として同時配信数の上限に達している旨を返す。
 * それ以外の予期しないエラーは従来通り 500 Internal Server Error として返す。
 * @param res: express.Response
 * @param err: unknown
 * @return express.Response
 */
export const responseStreamStartError = (res: express.Response, err: unknown): express.Response => {
    if (err instanceof Error && err.message === 'EncodeProcessManageModelCreateError') {
        return responseError(res, {
            code: 503,
            message: '同時配信数の上限に達しています',
        });
    }

    // 外部機器 (DLNA) の録画を入力にした配信
    if (err instanceof Error) {
        if (err.message === 'RecordingFileReferenceBusy')
            return responseError(res, { code: 409, message: err.message });
        if (err.message === 'ExternalSourceNotFound') return responseError(res, { code: 404, message: 'Not Found' });
        if (err.message === 'ExternalSourceUnavailable' || err.message === 'DlnaDisabled')
            return responseError(res, { code: 409, message: 'Unavailable' });
        if (err.message === 'ExternalSeekUnsupported')
            return responseError(res, { code: 400, message: 'この録画は開始位置の指定に対応していません' });
        if (err.message === 'ExternalSourceBadGateway' || err.message === 'ExternalServiceProbeTimeout')
            return responseError(res, { code: 502, message: 'Bad Gateway' });
    }

    return responseServerError(res, getErrorMessage(err));
};

export const responseJSON = (res: express.Response, code: number, body?: unknown): express.Response => {
    res.status(code);
    // non-cache
    res.header('Cache-Control', 'private, no-cache, no-store, must-revalidate');
    res.header('Expires', '-1');
    res.header('Pragma', 'no-cache');
    res.json(body);

    return res;
};

/**
 * PlayList を m3u8 としてレスポンスする
 */
export const responsePlayList = (req: express.Request, res: express.Response, list: IPlayList): void => {
    res.setHeader('Content-Type', 'application/x-mpegURL; charset="UTF-8"');
    const disposition = /firefox|Firefox/.test(<string>req.headers['user-agent']) ? 'inline' : 'attachment';
    res.setHeader('Content-Disposition', `${disposition}; filename*=UTF-8''${list.name};`);
    res.status(200);
    res.write(list.playList);
    res.end();
};

export const responseFile = (
    req: express.Request,
    res: express.Response,
    filePath: string,
    mime: string,
    download = false,
): fs.ReadStream | null => {
    const stat = fs.statSync(filePath);
    if (stat.isDirectory()) {
        throw new Error('file path is derectory');
    }

    const responseHeaders: Record<string, string | number> = {};
    if (download) {
        responseHeaders['Content-Type'] = 'application/octet-stream';
        responseHeaders['Content-disposition'] = `attachment; filename*=utf-8'ja'${encodeURIComponent(
            path.basename(filePath),
        )};`;
    } else {
        responseHeaders['Content-Type'] = mime;
    }

    const rangeResult = parseByteRangeHeader(req.method === 'GET' ? req.headers.range : undefined, stat.size);

    if (rangeResult.kind === 'none') {
        responseHeaders['Content-Length'] = stat.size;
        responseHeaders['Accept-Ranges'] = 'bytes';
        const stream = req.method === 'HEAD' ? null : fs.createReadStream(filePath);
        sendResponse(200, res, responseHeaders, stream, req);
        return stream;
    }

    if (rangeResult.kind === 'unsatisfiable') {
        responseHeaders['Content-Range'] = 'bytes */' + stat.size;
        sendResponse(416, res, responseHeaders, null);
        return null;
    }

    const { start, end } = rangeResult.range;

    responseHeaders['Content-Range'] = `bytes ${start}-${end}/${stat.size}`;
    responseHeaders['Content-Length'] = end - start + 1;
    responseHeaders['Accept-Ranges'] = 'bytes';

    const option = { start: start, end: end };
    const stream = req.method === 'HEAD' ? null : fs.createReadStream(filePath, option);
    sendResponse(206, res, responseHeaders, stream, req);
    return stream;
};

const sendResponse = (
    code: number,
    res: express.Response,
    responseHeaders: Record<string, string | number>,
    readable: fs.ReadStream | null,
    req?: express.Request,
): void => {
    res.status(code);
    res.set(responseHeaders);

    if (readable === null) {
        res.end();
    } else {
        readable.once('error', () => {
            if (!res.destroyed) res.destroy();
        });
        readable.on('open', () => {
            readable.pipe(res);
        });

        attachFileStreamLifecycle(readable, res, req);
    }
};

/** レスポンス切断時に Range 読み出しを確実に終了する。 */
export const attachFileStreamLifecycle = (
    readable: fs.ReadStream,
    res: express.Response,
    req?: express.Request,
): void => {
    const destroy = (): void => {
        // close() は fd だけを閉じ、読み出し中の ReadStream を確実には止めない。
        // Range seek の連打では destroy() で旧要求を終了させる。
        if (readable.destroyed === false) readable.destroy();
    };
    readable.on('end', destroy);
    const onResponseClose = (): void => {
        if (res.writableEnded === false) destroy();
    };
    readable.on('error', () => {
        destroy();
        if (!res.destroyed && !res.writableEnded) res.destroy();
    });
    // 受信し切る前に要求が閉じた場合も読み出しを止める。destroy() は二重に呼んでも何もしない。
    const onRequestClose = (): void => {
        if (req !== undefined && (req.aborted || req.complete === false)) destroy();
    };
    res.once('close', onResponseClose);
    req?.once('aborted', destroy);
    req?.once('close', onRequestClose);
    readable.once('close', () => {
        res.off('close', onResponseClose);
        req?.off('aborted', destroy);
        req?.off('close', onRequestClose);
    });
};

export const isSecureProtocol = (req: express.Request): boolean => {
    return (
        req.header('x-forwarded-proto') === 'https' ||
        req.header('X-Forwarded-Proto') === 'https' ||
        req.protocol === 'https'
    );
};

/**
 * クライアントがアクセスに使ったポート番号を返す。
 * 同じサーバーへ LAN 直アクセス・リバースプロキシ経由など複数の経路で繋がれるため、
 * 「今どの経路で来たか」を知る必要がある場合に使う
 * @param req: express.Request
 * @return number | null 判別できない場合は null
 */
export const getAccessPort = (req: express.Request): number | null => {
    // プロキシが付ける X-Forwarded-Host を優先する (Host は書き換えられていることがあるため)
    const host = req.header('x-forwarded-host') ?? req.header('host') ?? null;
    if (host === null) {
        return null;
    }

    // 複数のプロキシを経由すると "front, back" のように連結されるので、最初 (クライアントに近い側) を見る
    const target = host.split(',')[0].trim();

    // ポートの指定が無ければプロトコルの既定ポート
    // (IPv6 リテラルは [::1]:8888 の形で来るため、閉じ括弧より後ろだけを見る)
    const portSeparatorIndex = target.lastIndexOf(':');
    const closeBracketIndex = target.lastIndexOf(']');
    if (portSeparatorIndex === -1 || portSeparatorIndex < closeBracketIndex) {
        return isSecureProtocol(req) === true ? 443 : 80;
    }

    const port = parseInt(target.slice(portSeparatorIndex + 1), 10);

    return isNaN(port) === true ? null : port;
};
