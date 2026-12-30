import * as fs from 'fs';
import type { IncomingMessage, ServerResponse } from 'http';
import { Readable } from 'stream';
import IDlnaLibrary from './IDlnaLibrary';
import DlnaStreamLimiter from './DlnaStreamLimiter';
import { DlnaSiRewriter, DlnaSiTracker, PID_SIT, packetizeSection } from './DlnaTsSi';

/** sit: Panasonic のレコーダーと同じ部分 TS (番組情報は SIT)。broadcast: 放送波の SI を整えて渡す */
export type DlnaLiveSiFormat = 'sit' | 'broadcast';

const TS_PACKET = 188;
const TTS_PACKET = 192;
const START_TIMEOUT_MS = 10000;
const IDLE_TIMEOUT_MS = 30000;
// 放送波のロゴ (CDT) は数分おきにしか来ないので、流れてこない間は覚えているものを差し込む
const CDT_INJECT_INTERVAL_MS = 2000;
const CDT_QUIET_MS = 5000;
// SIT は 0.5 秒おきに送る (Panasonic のレコーダーと同じくらい)
const SIT_INTERVAL_MS = 500;
const SERVICE_ID_MODULO = 100000;
// 覚えた表の保存。大きいので、変更があっても 5 分に 1 回までにする。保存するのは直近に使った 20 チャンネルまで
const SI_SAVE_INTERVAL_MS = 5 * 60 * 1000;
const SI_SAVE_MAX_CHANNELS = 20;
const SI_CACHE_VERSION = 1;

type PersistedSi = Record<
    string,
    { serviceId: number; pmtPid: number | null; sections: Array<{ key: string; at: number; hex: string }> }
>;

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

/** 188 バイトの TS を、4 バイトのタイムスタンプ (上位 2 bit はコピー許可 = 0、下位 30 bit は 27 MHz の到着時刻) を前置した 192 バイトに変える */
async function* toTimestamped(source: AsyncGenerator<Buffer>): AsyncGenerator<Buffer> {
    const base = process.hrtime.bigint();
    let previous = 0;
    for await (const bytes of source) {
        const now = Number(process.hrtime.bigint() - base);
        const count = bytes.length / TS_PACKET;
        const out = Buffer.allocUnsafe(count * TTS_PACKET);
        for (let i = 0; i < count; i++) {
            const nanoseconds = previous + ((now - previous) * i) / count;
            out.writeUInt32BE(Math.floor((nanoseconds * 27) / 1000) % 0x40000000, i * TTS_PACKET);
            bytes.copy(out, i * TTS_PACKET + 4, i * TS_PACKET, (i + 1) * TS_PACKET);
        }
        previous = now;
        yield out;
    }
}

/** 流れてくる TS の表 (番組情報・局名・ロゴ・時刻) を覚え、配信の先頭と、ロゴが流れてこない間に差し込む */
async function* withSi(
    source: AsyncGenerator<Buffer>,
    si: DlnaSiTracker,
    serviceId: number,
    format: DlnaLiveSiFormat,
    normalize: boolean,
    onTick: (now: number) => void,
): AsyncGenerator<Buffer> {
    const counters = new Map<number, number>();
    const sit = format === 'sit';
    const prefix = sit ? si.buildSitPrefix(Date.now(), counters) : si.buildPrefix(Date.now(), counters);
    if (prefix.length > 0) yield prefix;
    // sit: NIT・SDT・EIT・時刻を取り除き、PAT を付け替える。broadcast: 他のサービスの SDT・EIT を取り除き、現在の番組を実行中にする。
    // 連続性カウンタは、先頭の表と共通
    const rewriter = sit || normalize ? new DlnaSiRewriter(serviceId, counters, sit) : null;
    let lastCdtSeen = 0;
    let lastInject = Date.now();
    let lastSit = Date.now();
    for await (const bytes of source) {
        const now = Date.now();
        if (si.feed(bytes, now)) lastCdtSeen = now;
        onTick(now);
        yield rewriter === null ? bytes : rewriter.process(bytes);
        if (sit) {
            if (now - lastSit >= SIT_INTERVAL_MS) {
                lastSit = now;
                const table = si.buildSit(now);
                if (table !== null) yield Buffer.concat(packetizeSection(PID_SIT, table, counters));
            }
        } else if (now - lastInject >= CDT_INJECT_INTERVAL_MS && now - lastCdtSeen >= CDT_QUIET_MS && si.hasCdt()) {
            lastInject = now;
            yield si.buildCdt(counters);
        }
    }
}

const TTS_FEATURES =
    'DLNA.ORG_PN=MPEG_TS_JP_T;DLNA.ORG_OP=00;DLNA.ORG_CI=0;DLNA.ORG_FLAGS=01110000000000000000000000000000';

function liveHeaders(res: ServerResponse, tts = false): void {
    res.setHeader('Content-Type', tts ? 'video/vnd.dlna.mpeg-tts' : 'video/mpeg');
    res.setHeader('Accept-Ranges', 'none');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('transferMode.dlna.org', 'Streaming');
    res.setHeader('contentFeatures.dlna.org', tts ? TTS_FEATURES : 'DLNA.ORG_OP=00;DLNA.ORG_CI=0');
}

export default class DlnaLiveStreamer {
    // Reserve delivery slots for recordings; a single TV is the default tuner consumer.
    // テレビは同じ URL を短い間隔で 2 回取りに来る (1 回目を閉じる前に 2 回目が来る) ので、2 本まで許す
    private readonly liveSlots = new DlnaStreamLimiter(2);
    // チャンネルごとの表 (SI)。接続をまたいで使い回す。Map の順序は「直近に使った順」
    private readonly trackers = new Map<number, DlnaSiTracker>();
    private persisted: PersistedSi = {};
    private lastSaveAt = 0;
    private saving = false;

    /**
     * @param siCachePath: string | undefined 覚えた表の保存先。再起動後の最初の再生から使うため (省略時は保存しない)
     * @param normalizeSi: boolean siFormat が broadcast のとき、配信する SI を 1 サービスだけの TS の形に整える (既定 true)
     * @param siFormat: DlnaLiveSiFormat 配信する SI の形 (既定 sit: Panasonic のレコーダーと同じ部分 TS)
     */
    constructor(
        private readonly library: IDlnaLibrary,
        private readonly slots: DlnaStreamLimiter,
        private readonly injectSi = true,
        private readonly siCachePath?: string,
        private readonly normalizeSi = true,
        private readonly siFormat: DlnaLiveSiFormat = 'sit',
    ) {
        if (siCachePath !== undefined) this.loadSiCache(siCachePath);
    }

    private loadSiCache(file: string): void {
        try {
            const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as { version?: number; channels?: PersistedSi };
            if (
                parsed.version === SI_CACHE_VERSION &&
                parsed.channels !== undefined &&
                typeof parsed.channels === 'object'
            )
                this.persisted = parsed.channels;
        } catch {
            this.persisted = {}; // 無い・壊れている場合は、覚え直す
        }
    }

    private trackerFor(channelId: number): DlnaSiTracker {
        let tracker = this.trackers.get(channelId);
        if (tracker === undefined) {
            tracker = new DlnaSiTracker(channelId % SERVICE_ID_MODULO, this.normalizeSi);
            const saved = this.persisted[String(channelId)];
            if (saved !== undefined) tracker.importState(saved);
        } else {
            this.trackers.delete(channelId); // 直近に使った順にするため入れ直す
        }
        this.trackers.set(channelId, tracker);
        return tracker;
    }

    /** 変更があれば、5 分に 1 回までファイルへ保存する (配信を止めないよう、非同期で書く) */
    private maybeSaveSiCache(now: number): void {
        if (this.siCachePath === undefined || this.saving || now - this.lastSaveAt < SI_SAVE_INTERVAL_MS) return;
        const recent = [...this.trackers.entries()].slice(-SI_SAVE_MAX_CHANNELS);
        if (!recent.some(([, tracker]) => tracker.isDirty())) return;
        this.lastSaveAt = now;
        this.saving = true;
        const channels: PersistedSi = {};
        for (const [id, tracker] of recent) {
            channels[String(id)] = tracker.exportState();
            tracker.clearDirty();
        }
        this.persisted = channels;
        const file = this.siCachePath;
        const temporary = `${file}.tmp`;
        fs.promises
            .writeFile(temporary, JSON.stringify({ version: SI_CACHE_VERSION, channels }), { mode: 0o600 })
            .then(() => fs.promises.rename(temporary, file))
            .catch(() => undefined) // 保存に失敗しても配信には影響させない
            .finally(() => {
                this.saving = false;
            });
    }

    public getActiveCount(): number {
        return this.liveSlots.getActiveCount();
    }

    public async serve(req: IncomingMessage, res: ServerResponse, id: number, tts = false): Promise<void> {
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
            liveHeaders(res, tts);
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
            // 最初の映像データを待たずにヘッダーを返す (選局に 1〜2 秒かかる間にテレビが諦めないように)
            liveHeaders(res, tts);
            res.flushHeaders();
            let received = false;
            const transport = this.injectSi
                ? withSi(
                      clearTransport(source),
                      this.trackerFor(id),
                      id % SERVICE_ID_MODULO,
                      this.siFormat,
                      this.normalizeSi,
                      now => this.maybeSaveSiCache(now),
                  )
                : clearTransport(source);
            for await (const bytes of tts ? toTimestamped(transport) : transport) {
                if (controller.signal.aborted || res.destroyed) return;
                clearTimeout(timer);
                timer = setTimeout(timeout, IDLE_TIMEOUT_MS);
                received = true;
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
