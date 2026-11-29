import * as dns from 'node:dns/promises';
import * as http from 'node:http';
import * as net from 'node:net';
import { pipeline } from 'node:stream/promises';
import { injectable } from 'inversify';
import IDlnaPlaybackProxy from './IDlnaPlaybackProxy';

/** IP を比較用の IPv4 または展開済み IPv6 に変換する。 */
function normalizeAddress(value: string): string | null {
    const address = value.split('%')[0];
    const family = net.isIP(address);
    if (family === 4) return address;
    if (family !== 6) return null;
    const canonical = new URL(`http://[${address}]/`).hostname.slice(1, -1);
    const sides = canonical.split('::');
    const left = sides[0] === '' ? [] : sides[0].split(':');
    const right = sides.length < 2 || sides[1] === '' ? [] : sides[1].split(':');
    const groups = [...left, ...Array(8 - left.length - right.length).fill('0'), ...right].map(part =>
        parseInt(part, 16),
    );
    if (groups.length !== 8 || groups.some(part => !Number.isInteger(part))) return null;
    if (groups.slice(0, 5).every(part => part === 0) && groups[5] === 0xffff) {
        return `${groups[6] >> 8}.${groups[6] & 255}.${groups[7] >> 8}.${groups[7] & 255}`;
    }
    return groups.map(part => part.toString(16)).join(':');
}

/** sidecar と同じプライベート・リンクローカル範囲に限定する。 */
export function isAllowedDlnaAddress(value: string): boolean {
    const address = normalizeAddress(value);
    if (address === null) return false;
    if (net.isIP(address) === 4) {
        const [a, b, c, d] = address.split('.').map(Number);
        if (a === 169 && b === 254 && c === 169 && d === 254) return false;
        return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
    }
    const groups = address.split(':').map(part => parseInt(part, 16));
    if (address === 'fd00:ec2:0:0:0:0:0:254') return false;
    return (groups[0] & 0xfe00) === 0xfc00 || (groups[0] & 0xffc0) === 0xfe80;
}

async function resolveHost(hostname: string): Promise<string[]> {
    const host = hostname.startsWith('[') ? hostname.slice(1, -1) : hostname;
    const results = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true, verbatim: true });
    if (results.length === 0 || results.some(result => !isAllowedDlnaAddress(result.address)))
        throw new Error('Unsafe destination');
    return results.map(result => normalizeAddress(result.address) as string);
}

async function resolveDestinations(
    resourceHost: string,
    locationHost: string,
    req: http.IncomingMessage,
    res: http.ServerResponse,
): Promise<[string[], string[]]> {
    let timer: NodeJS.Timeout | undefined;
    let stop: (() => void) | undefined;
    try {
        return await Promise.race([
            Promise.all([resolveHost(resourceHost), resolveHost(locationHost)]),
            new Promise<never>((_resolve, reject) => {
                stop = () => reject(new Error('Client disconnected'));
                req.once('aborted', stop);
                res.once('close', stop);
                timer = setTimeout(() => reject(new Error('DNS timeout')), 5000);
                if (req.aborted || res.destroyed) stop();
            }),
        ]);
    } finally {
        if (timer !== undefined) clearTimeout(timer);
        if (stop !== undefined) {
            req.off('aborted', stop);
            res.off('close', stop);
        }
    }
}

/** DLNA 機器への接続先を検証し、検証済み IP に固定して中継する。 */
@injectable()
export default class DlnaPlaybackProxy implements IDlnaPlaybackProxy {
    /** 同時に中継している本数 (上限 4) */
    private active = 0;
    /** 上流からデータが来ないときに切るまでの時間 (ms) */
    private idleTimeoutMs = 30000;

    /**
     * 配信元の応答をクライアントへ中継する。
     * @param req クライアントの要求
     * @param res クライアントへの応答
     * @param resourceUrl 機器から得たリソース URL
     * @param deviceLocation 機器の location URL
     */
    public async stream(
        req: http.IncomingMessage,
        res: http.ServerResponse,
        resourceUrl: string,
        deviceLocation: string,
    ): Promise<void> {
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        if (this.active >= 4) {
            res.statusCode = 503;
            res.end();
            return;
        }
        this.active++;
        try {
            const resource = new URL(resourceUrl);
            const location = new URL(deviceLocation);
            if (
                resource.protocol !== 'http:' ||
                resource.username ||
                resource.password ||
                !resource.hostname ||
                !['http:', 'https:'].includes(location.protocol) ||
                location.username ||
                location.password ||
                !location.hostname
            ) {
                throw new Error('Unsafe destination');
            }
            const [addresses, deviceAddresses] = await resolveDestinations(
                resource.hostname,
                location.hostname,
                req,
                res,
            );
            if (addresses.some(address => !deviceAddresses.includes(address))) throw new Error('Destination mismatch');
            if (req.aborted || res.destroyed) return;
            await this.forward(req, res, resource, addresses[0]);
        } catch {
            if (!res.headersSent && !res.destroyed) {
                res.statusCode = 502;
                res.end();
            } else if (!res.destroyed) {
                res.destroy();
            }
        } finally {
            this.active--;
        }
    }

    private async forward(
        req: http.IncomingMessage,
        res: http.ServerResponse,
        url: URL,
        address: string,
    ): Promise<void> {
        await new Promise<void>((resolve, reject) => {
            const headers: http.OutgoingHttpHeaders = { host: url.host };
            if (req.headers.range !== undefined) headers.range = req.headers.range;
            const upstream = http.request({
                hostname: address,
                family: net.isIP(address),
                port: url.port || 80,
                method: req.method === 'HEAD' ? 'HEAD' : 'GET',
                path: `${url.pathname}${url.search}`,
                headers,
                agent: false,
            });
            let incoming: http.IncomingMessage | undefined;
            const timeout = (): void => {
                incoming?.destroy();
                upstream.destroy(new Error('Upstream timeout'));
            };
            let timer: NodeJS.Timeout | undefined = setTimeout(timeout, 5000);
            const clearTimer = (): void => {
                if (timer !== undefined) clearTimeout(timer);
                timer = undefined;
            };
            const stop = (): void => {
                incoming?.destroy();
                upstream.destroy();
                reject(new Error('Client disconnected'));
            };
            req.once('aborted', stop);
            res.once('close', stop);
            upstream.once('socket', socket => {
                socket.once('connect', () => {
                    clearTimer();
                    timer = setTimeout(timeout, 15000);
                });
            });
            // 2 回目以降の error でも未処理例外にしない
            upstream.on('error', () => reject(new Error('Upstream failed')));
            upstream.once('response', response => {
                incoming = response;
                clearTimer();
                const status = response.statusCode || 0;
                const type = response.headers['content-type'];
                const encoding = response.headers['content-encoding'];
                if (
                    ![200, 206, 416].includes(status) ||
                    (encoding !== undefined && encoding.toLowerCase().trim() !== 'identity') ||
                    ((status !== 416 || type !== undefined) &&
                        (typeof type !== 'string' ||
                            !/^(video\/[^\s;]+|application\/octet-stream)(?:\s*;|\s*$)/i.test(type)))
                ) {
                    response.destroy();
                    reject(new Error('Invalid upstream response'));
                    return;
                }
                res.statusCode = status;
                for (const name of ['content-type', 'content-length', 'content-range', 'accept-ranges'] as const) {
                    const value = response.headers[name];
                    if (
                        value !== undefined &&
                        (name !== 'content-type' ||
                            (typeof value === 'string' &&
                                /^(video\/[^\s;]+|application\/octet-stream)(?:\s*;|\s*$)/i.test(value)))
                    )
                        res.setHeader(name, value);
                }
                if (req.method === 'HEAD') {
                    response.destroy();
                    res.end();
                    resolve();
                    return;
                }
                // 一時停止などで視聴側が読まない間はデータが流れない。上流の無応答とは区別し、再開後に数え直す
                const onIdle = (): void => {
                    if (res.writableNeedDrain === true) timer = setTimeout(onIdle, this.idleTimeoutMs);
                    else timeout();
                };
                const resetTimeout = (): void => {
                    clearTimer();
                    if (res.destroyed === false) timer = setTimeout(onIdle, this.idleTimeoutMs);
                };
                timer = setTimeout(timeout, 15000);
                response.on('data', resetTimeout);
                res.on('drain', resetTimeout);
                pipeline(response, res)
                    .finally(() => {
                        res.off('drain', resetTimeout);
                        clearTimer();
                    })
                    .then(resolve, () => reject(new Error('Upstream failed')));
            });
            upstream.once('close', () => {
                clearTimer();
                req.off('aborted', stop);
                res.off('close', stop);
                if (!incoming) reject(new Error('Upstream closed'));
            });
            upstream.end();
        });
    }
}
