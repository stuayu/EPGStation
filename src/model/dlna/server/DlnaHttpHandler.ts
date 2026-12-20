import * as http from 'http';
import DlnaMediaStreamer from './DlnaMediaStreamer';
import DlnaSoapController, { DlnaControlService } from './DlnaSoapController';
import { DlnaServedAddress, isDlnaPeer } from './DlnaNetworkAddress';
import { resolveDlnaRoute } from './DlnaRoute';
import { SSDP_SERVER_HEADER } from './DlnaSsdpMessage';
import { DLNA_SOAP_BODY_LIMIT } from './DlnaSoapRequest';
import { CONNECTION_MANAGER_SCPD, CONTENT_DIRECTORY_SCPD, buildDeviceDescription } from './DlnaDescriptionXml';

export interface DlnaHttpHandlerOptions {
    // この待受の "IP:port"。Host ヘッダーがこれと一致しない要求は 403 にする
    host: string;
    // 実際に待ち受ける宅内 IPv4 とネットマスク
    servedAddress: DlnaServedAddress;
    udn: string;
    friendlyName: string;
    soap: DlnaSoapController;
    streamer: DlnaMediaStreamer;
    // 診断用 (config の dlnaMediaServer.trace: true のときだけ)。要求の行・Host・UA・SOAP 本文・応答状態を出す
    trace?: (message: string) => void;
    // 機器記述へ JLabs などの宣言を足す (設定 compatDeclarations)
    compatDeclarations?: boolean;
}

/**
 * 1 つの待受 (IP:port) に対する HTTP 要求の処理。
 * Host の検証 → 経路の解決 → 処理、の順で行う。CORS ヘッダーは出さない
 * @param options: DlnaHttpHandlerOptions
 * @return http.RequestListener
 */
export const createDlnaHttpHandler = (options: DlnaHttpHandlerOptions): http.RequestListener => {
    const description = buildDeviceDescription({
        udn: options.udn,
        friendlyName: options.friendlyName,
        compatDeclarations: options.compatDeclarations,
    });

    return (req, res) => {
        const trace = options.trace;
        if (trace !== undefined) {
            const agent = String(req.headers['user-agent'] ?? '').slice(0, 80);
            trace(
                `DLNA ${req.socket.remoteAddress} ${req.method} ${req.url} host=${req.headers.host} ua=${agent} range=${req.headers.range ?? '-'}`,
            );
            res.on('finish', () => trace(`DLNA -> ${res.statusCode} ${req.method} ${(req.url ?? '').split('?')[0]}`));
            res.on('close', () =>
                trace(
                    `DLNA closed ${req.method} ${(req.url ?? '').split('?')[0]} after ${req.socket.bytesWritten} bytes`,
                ),
            );
        }
        const handle = async (): Promise<void> => {
            const host = req.headers.host;
            const isAllowed =
                typeof host === 'string' &&
                host.toLowerCase() === options.host.toLowerCase() &&
                isDlnaPeer(req.socket.remoteAddress, options.servedAddress) &&
                !Object.keys(req.headers).some(key => /^(forwarded|x-forwarded-|cf-|x-real-ip|via)/i.test(key));
            if (isAllowed === false) {
                return sendText(req, res, 403, 'Forbidden');
            }

            const method = req.method ?? '';
            const pathname = (req.url ?? '').split('?')[0];

            if (method === 'SUBSCRIBE' || method === 'UNSUBSCRIBE') {
                return sendText(req, res, 501, 'Not Implemented');
            }

            const route = resolveDlnaRoute(pathname);
            if (route === null) return sendText(req, res, 404, 'Not Found');

            const isRead = method === 'GET' || method === 'HEAD';
            switch (route.kind) {
                case 'description':
                    if (isRead === false) return sendText(req, res, 404, 'Not Found');
                    return sendXml(req, res, description);
                case 'scpd':
                    if (isRead === false) return sendText(req, res, 404, 'Not Found');
                    return sendXml(req, res, route.service === 'cd' ? CONTENT_DIRECTORY_SCPD : CONNECTION_MANAGER_SCPD);
                case 'control':
                    if (method !== 'POST') return sendText(req, res, 404, 'Not Found');
                    return await handleControl(req, res, route.service, options);
                case 'event':
                    return sendText(req, res, 404, 'Not Found');
                case 'live':
                    if (!isRead) return sendText(req, res, 405, 'Method Not Allowed');
                    return await options.streamer.live.serve(req, res, route.channelId, route.tts);
                case 'media':
                    if (isRead === false) return sendText(req, res, 404, 'Not Found');
                    return await options.streamer.serveMedia(req, res, route.videoFileId, route.tts);
                case 'thumb':
                    if (isRead === false) return sendText(req, res, 404, 'Not Found');
                    return await options.streamer.serveThumbnail(res, route.thumbnailId, method === 'HEAD');
            }
        };

        handle().catch(() => {
            if (res.headersSent === false) sendText(req, res, 500, 'Internal Server Error');
            else res.destroy();
        });
    };
};

/**
 * SOAP の制御要求を処理する。本文は 64KiB まで読み、超えたら 413 (読み切らずに接続を閉じる)
 * @param req: http.IncomingMessage
 * @param res: http.ServerResponse
 * @param service: DlnaControlService
 * @param options: DlnaHttpHandlerOptions
 */
const handleControl = async (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    service: DlnaControlService,
    options: DlnaHttpHandlerOptions,
): Promise<void> => {
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > DLNA_SOAP_BODY_LIMIT) {
        return sendTooLarge(res);
    }

    const body = await readLimitedBody(req, DLNA_SOAP_BODY_LIMIT);
    if (body === null) {
        return sendTooLarge(res);
    }

    options.trace?.(`DLNA SOAP ${String(req.headers.soapaction)} ${body.replace(/\s+/g, ' ').slice(0, 700)}`);
    const reply = await options.soap.handle({
        service,
        soapActionHeader: typeof req.headers.soapaction === 'string' ? req.headers.soapaction : undefined,
        contentType: req.headers['content-type'],
        body,
        // 待受アドレスと一致した検証済みの Host を使う
        baseUrl: `http://${req.headers.host}`,
    });
    res.statusCode = reply.status;
    options.trace?.(
        `DLNA SOAP reply ${reply.status} ${reply.body.length}B ${(/<errorCode>(\d+)</.exec(reply.body) ?? [])[1] ?? ''}`,
    );
    // UPnP 1.0 の制御応答は EXT ヘッダー (値なし) を必ず含む。SERVER は SSDP と同じ値にする
    res.setHeader('EXT', '');
    res.setHeader('SERVER', SSDP_SERVER_HEADER);
    res.setHeader('Content-Type', reply.contentType);
    res.setHeader('Content-Length', Buffer.byteLength(reply.body));
    res.end(reply.body);
};

/**
 * 本文を上限付きで読む。上限を超えたら null (読むのを止める)
 * @param req: http.IncomingMessage
 * @param limit: number
 * @return Promise<string | null>
 */
export const readLimitedBody = (req: http.IncomingMessage, limit: number): Promise<string | null> => {
    return new Promise(resolve => {
        const chunks: Buffer[] = [];
        let total = 0;
        let finished = false;
        const finish = (value: string | null): void => {
            if (finished) return;
            finished = true;
            req.removeListener('data', onData);
            req.removeListener('end', onEnd);
            req.removeListener('error', onError);
            resolve(value);
        };
        const onData = (chunk: Buffer): void => {
            total += chunk.length;
            if (total > limit) {
                req.pause();
                finish(null);
                return;
            }
            chunks.push(chunk);
        };
        const onEnd = (): void => finish(Buffer.concat(chunks).toString('utf8'));
        const onError = (): void => finish(null);
        req.on('data', onData);
        req.on('end', onEnd);
        req.on('error', onError);
    });
};

/**
 * 413 を返す。超過分の本文は読み捨てず、接続を閉じる (大きな送信で読み続けないため)
 * @param res: http.ServerResponse
 */
const sendTooLarge = (res: http.ServerResponse): void => {
    res.statusCode = 413;
    res.setHeader('Connection', 'close');
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.end('Payload Too Large');
};

/**
 * 本文を持たない短い応答 (本文が残っていれば読み捨てる)
 * @param req: http.IncomingMessage
 * @param res: http.ServerResponse
 * @param status: number
 * @param message: string
 */
const sendText = (req: http.IncomingMessage, res: http.ServerResponse, status: number, message: string): void => {
    req.resume();
    res.statusCode = status;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.end(req.method === 'HEAD' ? undefined : message);
};

/**
 * XML の応答 (GET / HEAD)
 * @param req: http.IncomingMessage
 * @param res: http.ServerResponse
 * @param xml: string
 */
const sendXml = (req: http.IncomingMessage, res: http.ServerResponse, xml: string): void => {
    req.resume();
    res.statusCode = 200;
    res.setHeader('Content-Type', 'text/xml; charset="utf-8"');
    res.setHeader('Content-Length', Buffer.byteLength(xml));
    res.end(req.method === 'HEAD' ? undefined : xml);
};
