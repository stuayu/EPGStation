import { Transform, TransformCallback } from 'stream';
import TsPacketFramer from '../../../operator/recording/TsPacketFramer';

type Code =
    | 'SOURCE_NO_DATA'
    | 'SOURCE_STALLED'
    | 'SOURCE_SCRAMBLED'
    | 'SOURCE_TS_ERROR'
    | 'SOURCE_DROP_DETECTED'
    | 'SOURCE_NO_VIDEO'
    | 'SOURCE_NO_AUDIO';
type Certainty = 'likely' | 'confirmed';

/** ライブ TS を変更せず品質を監視する。 */
export default class LiveTsHealthMonitor extends Transform {
    private static readonly DROP_THRESHOLD = 5;
    private readonly framer = new TsPacketFramer();
    private startedAt: number;
    private waitingForPipe: boolean;
    private lastBackpressureAt: number | null = null;
    private readonly timer: NodeJS.Timeout;
    private readonly active = new Set<Code>();
    private readonly cc = new Int8Array(8192).fill(-1);
    private readonly duplicate = new Uint8Array(8192);
    private readonly errorBuckets = new Uint32Array(10);
    private readonly errorSeconds = new Float64Array(10).fill(-1);
    private readonly byteBuckets = new Float64Array(10);
    private readonly byteSeconds = new Float64Array(10).fill(-1);
    private readonly sections = new Map<number, Buffer>();
    private pmtPid: number | null = null;
    private patVersion = -1;
    private patLastSection = -1;
    private readonly patSections = new Uint8Array(256);
    private patSectionCount = 0;
    private patCandidate: number | null = null;
    private readonly audioPidTable = new Uint8Array(8192);
    private pcrPid: number | null = null;
    private lastPcr: number | null = null;
    private lastTsErrorAt: number | null = null;
    private readonly scrambledSince = new Float64Array(8192).fill(-1);
    private readonly lastScrambledAt = new Float64Array(8192).fill(-1);
    private readonly scrambledPids = new Set<number>();
    private lastVideoAt: number | null = null;
    private lastAudioAt: number | null = null;
    private totalPackets = 0;
    private ccErrors = 0;
    private static readonly TEI_THRESHOLD = 10;
    private teiErrors = 0;
    private teiWindowStartedAt = 0;
    private teiWindowCount = 0;
    private scrambledPackets = 0;
    private pcrDiscontinuities = 0;
    private lastPacketAt: number | null = null;
    private patSeenAt: number | null = null;
    private pmtSeenAt: number | null = null;
    private videoPid: number | null = null;
    private audioPids: number[] = [];

    constructor(
        private readonly serviceId: number,
        private readonly now: () => number = Date.now,
        waitForPipe = false,
    ) {
        super();
        this.startedAt = now();
        this.waitingForPipe = waitForPipe;
        if (waitForPipe) {
            this.once('pipe', () => {
                this.startedAt = this.now();
                this.waitingForPipe = false;
            });
        }
        this.timer = setInterval(() => this.checkHealth(), 250);
        this.timer.unref();
    }

    /** 現在の統計値を返す。 */
    public getSnapshot(): {
        bytesPerSec: number;
        totalPackets: number;
        ccErrors: number;
        teiErrors: number;
        scrambledPackets: number;
        lastPacketAt: number | null;
        patSeenAt: number | null;
        pmtSeenAt: number | null;
        videoPid: number | null;
        audioPids: number[];
        pcrDiscontinuities: number;
    } {
        const sec = Math.floor(this.now() / 1000);
        let bytes = 0;
        for (let i = 0; i < 10; i++)
            if (sec - this.byteSeconds[i] < 10 && sec >= this.byteSeconds[i]) bytes += this.byteBuckets[i];
        return {
            bytesPerSec: bytes / 10,
            totalPackets: this.totalPackets,
            ccErrors: this.ccErrors,
            teiErrors: this.teiErrors,
            scrambledPackets: this.scrambledPackets,
            lastPacketAt: this.lastPacketAt,
            patSeenAt: this.patSeenAt,
            pmtSeenAt: this.pmtSeenAt,
            videoPid: this.videoPid,
            audioPids: [...this.audioPids],
            pcrDiscontinuities: this.pcrDiscontinuities,
        };
    }

    /** 時間経過による状態遷移を評価する。 */
    public checkHealth(): void {
        if (this.waitingForPipe) return;
        const now = this.now();
        // 下流が詰まるとこの Transform は上流を読めない。受信停止とは区別し、
        // 詰まりが解けた後も最後の監視時刻から改めて無データ時間を数える。
        if (this.isPaused() || this.readableLength >= this.readableHighWaterMark || this.writableLength > 0) {
            this.lastBackpressureAt = now;
        }
        const idle = now - Math.max(this.lastPacketAt ?? this.startedAt, this.lastBackpressureAt ?? this.startedAt);
        this.issue('SOURCE_STALLED', idle >= 3000, 'likely', 'TS の入力が停止しています');
        this.issue('SOURCE_NO_DATA', idle >= 10000, 'confirmed', 'TS の入力がありません');
        const sec = Math.floor(now / 1000);
        let errors = 0;
        for (let i = 0; i < 10; i++)
            if (sec >= this.errorSeconds[i] && sec - this.errorSeconds[i] < 10) errors += this.errorBuckets[i];
        this.issue(
            'SOURCE_DROP_DETECTED',
            errors > LiveTsHealthMonitor.DROP_THRESHOLD,
            'confirmed',
            '連続カウンタ異常が多発しています',
        );
        let scrambled = false;
        for (const pid of this.scrambledPids) {
            if (now - this.lastScrambledAt[pid] >= 1000) {
                this.scrambledPids.delete(pid);
                this.scrambledSince[pid] = -1;
            } else if (now - this.scrambledSince[pid] >= 2000) scrambled = true;
        }
        this.issue('SOURCE_SCRAMBLED', scrambled, 'confirmed', '映像または音声がスクランブルされています');
        if (now - this.startedAt >= 3000 && idle < 3000) {
            const videoMissing =
                this.videoPid === null || now - (this.lastVideoAt ?? this.pmtSeenAt ?? this.startedAt) >= 3000;
            const audioMissing =
                this.audioPids.length === 0 || now - (this.lastAudioAt ?? this.pmtSeenAt ?? this.startedAt) >= 3000;
            this.issue('SOURCE_NO_VIDEO', videoMissing, 'likely', '映像 PID がありません');
            this.issue('SOURCE_NO_AUDIO', audioMissing, 'likely', '音声 PID がありません');
            this.issue(
                'SOURCE_TS_ERROR',
                this.patSeenAt === null ||
                    this.pmtSeenAt === null ||
                    now - this.patSeenAt >= 3000 ||
                    now - this.pmtSeenAt >= 3000 ||
                    (this.lastTsErrorAt !== null && now - this.lastTsErrorAt < 10000),
                'likely',
                'PAT または PMT がありません',
            );
        }
    }

    public _transform(chunk: Buffer, _encoding: BufferEncoding, callback: TransformCallback): void {
        const now = this.now();
        const sec = Math.floor(now / 1000),
            slot = ((sec % 10) + 10) % 10;
        if (this.byteSeconds[slot] !== sec) {
            this.byteSeconds[slot] = sec;
            this.byteBuckets[slot] = 0;
        }
        this.byteBuckets[slot] += chunk.length;
        if (chunk.length > 0) this.lastPacketAt = now;
        const packets = this.framer.push(chunk);
        if (packets !== null)
            for (let offset = 0; offset < packets.length; offset += 188) this.parsePacket(packets, offset, now);
        this.push(chunk);
        callback();
    }

    public _destroy(error: Error | null, callback: (error?: Error | null) => void): void {
        clearInterval(this.timer);
        callback(error);
    }

    private issue(code: Code, present: boolean, certainty: Certainty, detail: string): void {
        if (present && !this.active.has(code)) {
            this.active.add(code);
            this.emit('issue', { code, certainty, detail });
        } else if (!present && this.active.delete(code)) this.emit('resolved', { code, certainty, detail });
    }

    private parsePacket(b: Buffer, o: number, now: number): void {
        const pid = ((b[o + 1] & 31) << 8) | b[o + 2],
            afc = (b[o + 3] >> 4) & 3,
            counter = b[o + 3] & 15;
        this.totalPackets++;
        if (b[o + 1] & 0x80) {
            this.teiErrors++;
            // 選局直後の数個や単発の TEI は正常な受信でも出る (実放送で 134,515 パケット中 1 個)。
            // 選局直後を除き、10 秒間に一定数を超えたときだけ異常とする
            if (now - this.startedAt >= 3000) {
                if (now - this.teiWindowStartedAt >= 10000) {
                    this.teiWindowStartedAt = now;
                    this.teiWindowCount = 0;
                }
                this.teiWindowCount++;
                if (this.teiWindowCount >= LiveTsHealthMonitor.TEI_THRESHOLD) {
                    this.lastTsErrorAt = now;
                    this.issue('SOURCE_TS_ERROR', true, 'confirmed', 'TEI を継続して検出しました');
                }
            }
            return;
        }
        if (afc === 0) return;
        const adaptation = (afc & 2) !== 0,
            payload = (afc & 1) !== 0;
        const length = adaptation ? b[o + 4] : 0;
        if (adaptation && length > 183) return;
        const discontinuity = adaptation && length > 0 && (b[o + 5] & 0x80) !== 0;
        if (pid !== 0x1fff && payload) {
            const previous = this.cc[pid];
            if (previous >= 0 && !discontinuity) {
                if (counter === previous && this.duplicate[pid] === 0) this.duplicate[pid] = 1;
                else {
                    if (
                        counter !== ((previous + 1) & 15) &&
                        (now - this.startedAt >= 3000 || this.pmtSeenAt !== null)
                    ) {
                        this.ccErrors++;
                        const sec = Math.floor(now / 1000),
                            slot = ((sec % 10) + 10) % 10;
                        if (this.errorSeconds[slot] !== sec) {
                            this.errorSeconds[slot] = sec;
                            this.errorBuckets[slot] = 0;
                        }
                        this.errorBuckets[slot]++;
                    }
                    this.duplicate[pid] = counter === previous ? 1 : 0;
                }
            } else this.duplicate[pid] = 0;
            this.cc[pid] = counter;
        } else if (discontinuity) this.cc[pid] = -1;
        if (pid === this.pcrPid && discontinuity) this.lastPcr = null;
        if (pid === this.pcrPid && adaptation && length >= 7 && b[o + 5] & 0x10) {
            const p = o + 6;
            const base = b[p] * 33554432 + b[p + 1] * 131072 + b[p + 2] * 512 + b[p + 3] * 2 + (b[p + 4] >> 7);
            const pcr = base * 300 + ((b[p + 4] & 1) << 8) + b[p + 5];
            if (this.lastPcr !== null && !discontinuity) {
                const delta = (pcr - this.lastPcr + 2576980377600) % 2576980377600;
                if (delta > 27000000) {
                    this.pcrDiscontinuities++;
                    this.lastTsErrorAt = now;
                    this.issue('SOURCE_TS_ERROR', true, 'confirmed', 'PCR 不連続を検出しました');
                }
            }
            this.lastPcr = pcr;
        }
        const isVideo = pid === this.videoPid,
            isAudio = this.audioPidTable[pid] === 1;
        if (payload && (isVideo || isAudio)) {
            if (isVideo) this.lastVideoAt = now;
            if (isAudio) this.lastAudioAt = now;
            if (b[o + 3] & 0xc0) {
                this.scrambledPackets++;
                if (this.scrambledSince[pid] < 0 || now - this.lastScrambledAt[pid] >= 1000)
                    this.scrambledSince[pid] = now;
                this.lastScrambledAt[pid] = now;
                this.scrambledPids.add(pid);
            } else {
                this.scrambledSince[pid] = -1;
                this.scrambledPids.delete(pid);
            }
        }
        const start = o + 4 + (adaptation ? length + 1 : 0);
        if (payload && start < o + 188 && (pid === 0 || pid === this.pmtPid))
            this.parseSection(pid, b.subarray(start, o + 188), (b[o + 1] & 0x40) !== 0, now);
    }

    private parseSection(pid: number, payload: Buffer, start: boolean, now: number): void {
        let data = payload;
        if (start) {
            const pointer = payload[0];
            if (pointer + 1 > payload.length) return;
            const old = this.sections.get(pid);
            if (old && pointer > 0)
                this.consumeSection(pid, Buffer.concat([old, payload.subarray(1, 1 + pointer)]), now);
            data = payload.subarray(1 + pointer);
            this.sections.delete(pid);
        } else {
            const old = this.sections.get(pid);
            if (!old) return;
            data = Buffer.concat([old, data]);
        }
        this.consumeSection(pid, data, now);
    }

    private consumeSection(pid: number, data: Buffer, now: number): void {
        while (data.length >= 3 && data[0] !== 0xff) {
            const size = 3 + (((data[1] & 15) << 8) | data[2]);
            if (size > 1024 || size < 12) {
                this.sections.delete(pid);
                return;
            }
            if (data.length < size) {
                this.sections.set(pid, Buffer.from(data));
                return;
            }
            const s = data.subarray(0, size);
            if (pid === 0 && s[0] === 0 && s[5] & 1) {
                this.patSeenAt = now;
                const version = (s[5] >> 1) & 31,
                    section = s[6],
                    lastSection = s[7];
                if (section > lastSection) return;
                if (version !== this.patVersion || lastSection !== this.patLastSection) {
                    this.patVersion = version;
                    this.patLastSection = lastSection;
                    this.patSections.fill(0);
                    this.patSectionCount = 0;
                    this.patCandidate = null;
                }
                if (!this.patSections[section]) {
                    this.patSections[section] = 1;
                    this.patSectionCount++;
                }
                for (let i = 8; i + 4 <= size - 4; i += 4)
                    if (((s[i] << 8) | s[i + 1]) === this.serviceId) {
                        this.patCandidate = ((s[i + 2] & 31) << 8) | s[i + 3];
                        break;
                    }
                if (this.patSectionCount === lastSection + 1 && this.patCandidate !== this.pmtPid) {
                    this.pmtPid = this.patCandidate;
                    this.pmtSeenAt = null;
                    this.videoPid = null;
                    this.audioPids = [];
                    this.audioPidTable.fill(0);
                    this.scrambledPids.clear();
                    this.scrambledSince.fill(-1);
                    this.pcrPid = null;
                    this.lastPcr = null;
                }
            } else if (pid === this.pmtPid && s[0] === 2 && ((s[3] << 8) | s[4]) === this.serviceId && s[5] & 1) {
                this.pmtSeenAt = now;
                const nextPcrPid = ((s[8] & 31) << 8) | s[9];
                if (nextPcrPid !== this.pcrPid) this.lastPcr = null;
                this.pcrPid = nextPcrPid;
                let video: number | null = null;
                const audio: number[] = [];
                for (let i = 12 + (((s[10] & 15) << 8) | s[11]); i + 5 <= size - 4;) {
                    const type = s[i],
                        esPid = ((s[i + 1] & 31) << 8) | s[i + 2],
                        len = ((s[i + 3] & 15) << 8) | s[i + 4];
                    if (i + 5 + len > size - 4) break;
                    if ([1, 2, 0x1b, 0x24].includes(type) && video === null) video = esPid;
                    if ([3, 4, 0x0f, 0x11, 0x81, 0x87].includes(type)) audio.push(esPid);
                    i += 5 + len;
                }
                if (video !== this.videoPid) this.lastVideoAt = now;
                if (audio.join(',') !== this.audioPids.join(',')) this.lastAudioAt = now;
                this.videoPid = video;
                for (const oldPid of this.audioPids) this.audioPidTable[oldPid] = 0;
                for (const audioPid of audio) this.audioPidTable[audioPid] = 1;
                for (const scrambledPid of this.scrambledPids)
                    if (scrambledPid !== video && this.audioPidTable[scrambledPid] === 0) {
                        this.scrambledPids.delete(scrambledPid);
                        this.scrambledSince[scrambledPid] = -1;
                    }
                this.audioPids = audio;
            }
            this.sections.delete(pid);
            data = data.subarray(size);
        }
        if (data.length > 0 && data.length < 3 && data[0] !== 0xff) this.sections.set(pid, Buffer.from(data));
    }
}
