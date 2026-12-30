import type { IncomingMessage, ServerResponse } from 'http';
import { Readable } from 'stream';
import IDlnaLibrary from './IDlnaLibrary';
import DlnaStreamLimiter from './DlnaStreamLimiter';

const TS_PACKET = 188;
const START_TIMEOUT_MS = 10000;
const IDLE_TIMEOUT_MS = 30000;

/** Pass through only complete, unscrambled MPEG-TS packets; no conversion or decoding. */
async function* clearTransport(stream: Readable): AsyncGenerator<Buffer> {
    let tail = Buffer.alloc(0);
    for await (const chunk of stream) {
        const bytes = tail.length ? Buffer.concat([tail, chunk]) : Buffer.from(chunk);
        const end = bytes.length - (bytes.length % TS_PACKET);
        for (let i = 0; i < end; i += TS_PACKET) {
            if (bytes[i] !== 0x47 || (bytes[i + 3] & 0xc0) !== 0) throw new Error('Unsupported live transport');
        }
        if (end) yield bytes.subarray(0, end);
        tail = Buffer.from(bytes.subarray(end));
    }
    if (tail.length) throw new Error('Incomplete live transport');
}

function liveHeaders(res: ServerResponse): void {
    res.setHeader('Content-Type', 'video/mpeg');
    res.setHeader('Accept-Ranges', 'none');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('transferMode.dlna.org', 'Streaming');
    res.setHeader('contentFeatures.dlna.org', 'DLNA.ORG_OP=00;DLNA.ORG_CI=0');
}

export default class DlnaLiveStreamer {
    // Reserve delivery slots for recordings; a single TV is the default tuner consumer.
    private readonly liveSlots = new DlnaStreamLimiter(1);
    constructor(
        private readonly library: IDlnaLibrary,
        private readonly slots: DlnaStreamLimiter,
    ) {}

    public getActiveCount(): number {
        return this.liveSlots.getActiveCount();
    }

    public async serve(req: IncomingMessage, res: ServerResponse, id: number): Promise<void> {
        const fail = (status: number): void => {
            if (!res.destroyed && !res.headersSent) {
                res.writeHead(status);
                res.end();
            } else if (!res.destroyed) res.destroy();
        };
        if (!this.library.hasLiveChannel || !this.library.openLive || !(await this.library.hasLiveChannel(id)))
            return fail(404);
        if (res.destroyed || res.closed) return;
        // A range beginning at zero is a normal GET for some renderers; random access is not possible.
        if (req.headers.range !== undefined && req.headers.range !== 'bytes=0-') return fail(416);
        if (req.method === 'HEAD') {
            liveHeaders(res);
            res.end();
            return;
        }
        const release = this.liveSlots.tryAcquire();
        if (!release) return fail(503);
        const releaseShared = this.slots.tryAcquire();
        if (!releaseShared) {
            release();
            return fail(503);
        }
        const controller = new AbortController();
        let source: Readable | undefined;
        let timer: ReturnType<typeof setTimeout>;
        const abort = (): void => {
            controller.abort();
            source?.destroy();
        };
        const timeout = (): void => {
            abort();
            fail(503);
        };
        timer = setTimeout(timeout, START_TIMEOUT_MS);
        res.once('close', abort);
        try {
            source = await this.library.openLive(id, controller.signal);
            if (controller.signal.aborted) return;
            let received = false;
            for await (const bytes of clearTransport(source)) {
                if (controller.signal.aborted || res.destroyed) return;
                clearTimeout(timer);
                timer = setTimeout(timeout, IDLE_TIMEOUT_MS);
                if (!received) {
                    liveHeaders(res);
                    received = true;
                }
                if (!res.write(bytes)) {
                    await new Promise<void>(resolve => {
                        const done = (): void => {
                            res.off('drain', done);
                            res.off('close', done);
                            resolve();
                        };
                        res.once('drain', done);
                        res.once('close', done);
                        if (res.destroyed || res.closed) done();
                    });
                }
            }
            if (!received) fail(503);
            else if (!res.destroyed) res.end();
        } catch {
            fail(503);
        } finally {
            clearTimeout(timer);
            res.off('close', abort);
            abort();
            releaseShared();
            release();
        }
    }
}
