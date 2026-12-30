'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const { DlnaSiTracker, DlnaSiRewriter, normalizeSection, packetizeSection, buildTdt, crc32Mpeg, PID_CDT } = require('../../dist/model/dlna/server/DlnaTsSi');

const SERVICE = 17408;

/** CRC 付きの長い形式のセクションを作る */
const section = (table, extension, number, body) => {
    const head = Buffer.from([table, 0xb0, 0, extension >> 8, extension & 0xff, 0xc1, number, number]);
    const length = head.length - 3 + body.length + 4;
    head[1] = 0xb0 | ((length >> 8) & 0x0f);
    head[2] = length & 0xff;
    const withoutCrc = Buffer.concat([head, body]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32Mpeg(withoutCrc));
    return Buffer.concat([withoutCrc, crc]);
};
const pat = pmtPid => section(0x00, 1, 0, Buffer.from([SERVICE >> 8, SERVICE & 0xff, 0xe0 | (pmtPid >> 8), pmtPid & 0xff]));
const pmt = () => section(0x02, SERVICE, 0, Buffer.from([0xe1, 0x00, 0xf0, 0x00]));
// 本来の形: original_network_id (2)、予約 (1)、サービス情報のループ (サービス ID 2、フラグ 1、実行状態とループ長 2)
const sdt = () => section(0x42, 32480, 0, Buffer.from([0x7e, 0xe0, 0xff, SERVICE >> 8, SERVICE & 0xff, 0xfc, 0x80, 0x00]));
const eit = number => section(0x4e, SERVICE, number, Buffer.from([0x7f, 0xe0, 0x7f, 0xe0, 0x00, 0x4e]));
const cdt = () => section(0xc8, 1, 0, Buffer.concat([Buffer.from([0x7f, 0xe0, 0x01, 0xf0, 0x00]), Buffer.alloc(3000, 0x5a)]));
const packets = (pid, data, counters = new Map()) => Buffer.concat(packetizeSection(pid, data, counters));
const pidsOf = buffer => {
    const pids = [];
    for (let i = 0; i + 188 <= buffer.length; i += 188) pids.push(((buffer[i + 1] & 0x1f) << 8) | buffer[i + 2]);
    return pids;
};

test('CRC-32 (MPEG) は正しい表で 0、1 ビット壊すと 0 でなくなる', () => {
    const good = pat(0x1f0);
    assert.equal(crc32Mpeg(good), 0);
    const bad = Buffer.from(good);
    bad[9] ^= 0x01;
    assert.notEqual(crc32Mpeg(bad), 0);
});

test('覚えた表を、配信の先頭として PAT → PMT → 時刻 → SDT → EIT → CDT の順に作り直す', () => {
    const si = new DlnaSiTracker(SERVICE);
    const now = 1_700_000_000_000;
    // PAT を先に読まないと PMT の PID が分からないので、PAT を含む流れで覚えさせる
    const stream = Buffer.concat([packets(0, pat(0x1f0)), packets(0x1f0, pmt()), packets(0x11, sdt()), packets(0x12, eit(0)), packets(0x12, eit(1)), packets(PID_CDT, cdt())]);
    assert.equal(si.feed(stream, now), true);
    assert.equal(si.hasCdt(), true);
    const prefix = si.buildPrefix(now + 1000);
    assert.equal(prefix.length % 188, 0);
    for (let i = 0; i < prefix.length; i += 188) assert.equal(prefix[i], 0x47);
    const order = [...new Set(pidsOf(prefix))];
    assert.deepEqual(order, [0x0, 0x1f0, 0x14, 0x11, 0x12, PID_CDT]);
});

test('現在と次の番組 (EIT) は 30 秒より古いものを先頭へ付けない。ロゴは古くても付ける', () => {
    const si = new DlnaSiTracker(SERVICE);
    const now = 1_700_000_000_000;
    si.feed(Buffer.concat([packets(0, pat(0x1f0)), packets(0x12, eit(0)), packets(PID_CDT, cdt())]), now);
    const fresh = pidsOf(si.buildPrefix(now + 10_000));
    assert.ok(fresh.includes(0x12));
    const stale = pidsOf(si.buildPrefix(now + 31_000));
    assert.ok(!stale.includes(0x12));
    assert.ok(stale.includes(PID_CDT));
});

test('壊れた表 (CRC 不一致) と、別のサービスの EIT は覚えない', () => {
    const si = new DlnaSiTracker(SERVICE);
    const broken = Buffer.from(sdt());
    broken[12] ^= 0xff;
    const other = section(0x4e, 99, 0, Buffer.from([0x7f, 0xe0]));
    si.feed(Buffer.concat([packets(0x11, broken), packets(0x12, other)]), 1);
    const pids = pidsOf(si.buildPrefix(2));
    assert.ok(!pids.includes(0x11) && !pids.includes(0x12));
});

test('複数パケットにまたがる表と、1 パケットに続けて入る表を取りこぼさない', () => {
    const si = new DlnaSiTracker(SERVICE);
    si.feed(Buffer.concat([packets(0, pat(0x1f0)), packets(PID_CDT, cdt()), packets(PID_CDT, cdt())]), 1);
    const counters = new Map();
    const first = si.buildCdt(counters);
    const second = si.buildCdt(counters);
    assert.equal(first.length > 188 * 3, true);
    // 連続性カウンタは差し込みのたびに続く (0 から数え直さない)
    assert.equal(second[3] & 0x0f, ((first[first.length - 188 + 3] & 0x0f) + 1) & 0x0f);
});

test('TDT は日本時間の現在時刻 (MJD + BCD) で、CRC を持たない 8 バイト', () => {
    // 2026-12-20 18:30:15 JST = 09:30:15 UTC
    const tdt = buildTdt(Date.UTC(2026, 11, 20, 9, 30, 15));
    assert.equal(tdt.length, 8);
    assert.deepEqual([...tdt.subarray(0, 3)], [0x70, 0x70, 0x05]);
    assert.equal((tdt[3] << 8) | tdt[4], 61394); // 2026-12-20 の MJD
    assert.deepEqual([...tdt.subarray(5)], [0x18, 0x30, 0x15]);
});

const scheduleSection = (table, number) => section(table, SERVICE, number, Buffer.alloc(40, number + 1));

test('番組表 (EIT[schedule]) も覚えて、現在と次の番組の後ろへ付ける。30 分より古いものは使わない', () => {
    const si = new DlnaSiTracker(SERVICE);
    const now = 1_700_000_000_000;
    const stream = Buffer.concat([
        packets(0, pat(0x1f0)),
        packets(0x12, eit(0)),
        packets(0x12, scheduleSection(0x50, 0)),
        packets(0x12, scheduleSection(0x58, 8)),
        // 別のサービスの番組表は覚えない
        packets(0x12, section(0x50, 99, 0, Buffer.alloc(40, 1))),
    ]);
    si.feed(stream, now);
    const fresh = si.buildPrefix(now + 10_000);
    // PAT, TDT, EIT p/f, EIT schedule x2 の順
    assert.deepEqual(pidsOf(fresh).filter((pid, index, all) => index === 0 || pid !== all[index - 1]), [0x0, 0x14, 0x12]);
    const eitSections = (() => {
        const out = [];
        for (let i = 0; i < fresh.length; i += 188) if (((fresh[i + 1] & 0x1f) << 8 | fresh[i + 2]) === 0x12 && (fresh[i + 1] & 0x40)) out.push(fresh[i + 5]);
        return out;
    })();
    assert.deepEqual(eitSections, [0x4e, 0x50, 0x58]);
    const old = si.buildPrefix(now + 31 * 60_000);
    assert.equal(pidsOf(old).includes(0x12), false); // p/f も番組表も古いので付けない
});

test('覚えた表は保存して読み直せる。CRC が壊れたものは読み込まない', () => {
    const a = new DlnaSiTracker(SERVICE);
    const now = 1_700_000_000_000;
    a.feed(Buffer.concat([packets(0, pat(0x1f0)), packets(0x11, sdt()), packets(PID_CDT, cdt())]), now);
    assert.equal(a.isDirty(), true);
    const state = JSON.parse(JSON.stringify(a.exportState()));
    const b = new DlnaSiTracker(SERVICE);
    b.importState(state);
    assert.equal(b.hasCdt(), true);
    assert.equal(b.buildPrefix(now + 1000).length, a.buildPrefix(now + 1000).length);
    const broken = JSON.parse(JSON.stringify(state));
    broken.sections[1].hex = broken.sections[1].hex.replace(/.$/, c => (c === '0' ? '1' : '0'));
    const c = new DlnaSiTracker(SERVICE);
    c.importState(broken);
    assert.equal(c.exportState().sections.length, state.sections.length - 1);
    assert.doesNotThrow(() => c.importState({ sections: 'x', pmtPid: 'y' }));
});

/** 複数サービスの SDT (サービス ID 17408 / 17409 / 17792) */
const sdtMulti = () => {
    const entry = id => Buffer.from([id >> 8, id & 0xff, 0xfc, 0x80, 0x02, 0x48, 0x00]);
    return section(0x42, 32480, 0, Buffer.concat([Buffer.from([0x7e, 0xe0, 0xff]), entry(17408), entry(17409), entry(17792)]));
};
/** 現在 (section 0) / 次 (section 1) の EIT。event は 1 つ、running_status=0 */
const eitEvent = (service, number) => {
    const event = Buffer.from([0x84, 0xfb, 0xe0, 0x00, 0x19, 0x00, 0x00, 0x00, 0x30, 0x00, 0x00, 0x03, 0x54, 0x01, 0x20]);
    return section(0x4e, service, number, Buffer.concat([Buffer.from([0x7e, 0xe0, 0x7e, 0xe0, 0x01, 0x4e]), event]));
};
const readSections = bytes => {
    const out = [];
    let buf = Buffer.alloc(0);
    for (let i = 0; i + 188 <= bytes.length; i += 188) {
        const pl = bytes.subarray(i + 4, i + 188);
        if (bytes[i + 1] & 0x40) {
            buf = Buffer.concat([buf, pl.subarray(1, 1 + pl[0])]);
            buf = Buffer.from(pl.subarray(1 + pl[0]));
        } else buf = Buffer.concat([buf, pl]);
        while (buf.length >= 3 && buf[0] !== 0xff) {
            const len = 3 + (((buf[1] & 0xf) << 8) | buf[2]);
            if (buf.length < len) break;
            out.push(buf.subarray(0, len));
            buf = buf.subarray(len);
        }
    }
    return out;
};

test('SDT は対象サービスだけを残し、長さと CRC を付け直す。別の TS の SDT は捨てる', () => {
    const normalized = normalizeSection(0x11, sdtMulti(), SERVICE);
    assert.equal(crc32Mpeg(normalized), 0);
    assert.equal(((normalized[1] & 0xf) << 8 | normalized[2]) + 3, normalized.length);
    assert.equal(normalized.length, 11 + 7 + 4);
    assert.equal((normalized[11] << 8) | normalized[12], SERVICE);
    assert.equal(normalizeSection(0x11, section(0x46, 32480, 0, Buffer.alloc(10)), SERVICE), null);
    assert.equal(normalizeSection(0x11, section(0x42, 32480, 0, Buffer.concat([Buffer.from([0x7e, 0xe0, 0xff]), Buffer.from([0x45, 0x00, 0xfc, 0x80, 0x00])])), SERVICE), null);
});

test('EIT は対象サービスだけを残し、現在の番組を実行中 (4)、次の番組を未実行 (1) にして CRC を付け直す', () => {
    const present = normalizeSection(0x12, eitEvent(SERVICE, 0), SERVICE);
    const following = normalizeSection(0x12, eitEvent(SERVICE, 1), SERVICE);
    assert.equal(crc32Mpeg(present), 0);
    assert.equal(present[14 + 10] >> 5, 4);
    assert.equal(following[14 + 10] >> 5, 1);
    assert.equal(normalizeSection(0x12, eitEvent(99, 0), SERVICE), null);
    assert.equal(normalizeSection(0x12, section(0x4f, SERVICE, 0, Buffer.alloc(20)), SERVICE), null);
});

test('流れの中の SDT・EIT を作り直して同じ位置へ入れ、映像などのパケットは触らない', () => {
    const video = Buffer.alloc(188, 0xaa);
    video[0] = 0x47;
    video[1] = 0x01;
    video[2] = 0x00; // PID 0x100
    const counters = new Map();
    const rewriter = new DlnaSiRewriter(SERVICE, counters);
    const input = Buffer.concat([video, packets(0x11, sdtMulti()), video, packets(0x12, eitEvent(17409, 0)), packets(0x12, eitEvent(SERVICE, 0)), video]);
    const output = rewriter.process(input);
    assert.equal(output.length % 188, 0);
    // 映像は先頭・途中・末尾の 3 つがそのまま残る
    const videoCount = pidsOf(output).filter(pid => pid === 0x100).length;
    assert.equal(videoCount, 3);
    const sdts = readSections(Buffer.concat(pidsOf(output).map((pid, i) => (pid === 0x11 ? output.subarray(i * 188, (i + 1) * 188) : Buffer.alloc(0)))));
    assert.equal(sdts.length, 1);
    assert.equal(sdts[0].length, 22); // 対象サービス 1 つだけ
    const eits = readSections(Buffer.concat(pidsOf(output).map((pid, i) => (pid === 0x12 ? output.subarray(i * 188, (i + 1) * 188) : Buffer.alloc(0)))));
    assert.equal(eits.length, 1); // 別サービスの EIT は消える
    assert.equal(eits[0][14 + 10] >> 5, 4);
    // 連続性カウンタは共通の counters で続く
    assert.equal(counters.get(0x11), 1);
});

test('整えない設定 (normalize=false) では先頭へ付ける表も、取り込んだままにする', () => {
    const si = new DlnaSiTracker(SERVICE, false);
    si.feed(Buffer.concat([packets(0, pat(0x1f0)), packets(0x11, sdtMulti())]), 1);
    const prefix = si.buildPrefix(2);
    const sdts = readSections(Buffer.concat(pidsOf(prefix).map((pid, i) => (pid === 0x11 ? prefix.subarray(i * 188, (i + 1) * 188) : Buffer.alloc(0)))));
    assert.equal(sdts[0].length, sdtMulti().length);
});

// ---- SIT (Panasonic のレコーダーと同じ部分 TS) ----
const SIT_NOW = 1_700_000_000_000;
const sdtWithService = () =>
    section(
        0x42,
        32480,
        0,
        Buffer.concat([Buffer.from([0x7e, 0xe0, 0xff, SERVICE >> 8, SERVICE & 0xff, 0xfc, 0x80, 0x0c]), Buffer.from([0x48, 0x0a, 0x01, 0x03, 0x4e, 0x48, 0x4b, 0x00, 0x00, 0x00, 0x00, 0x00])]),
    );
const eitPresent = () =>
    section(
        0x4e,
        SERVICE,
        0,
        Buffer.concat([
            Buffer.from([0x7e, 0xe0, 0x7e, 0xe0, 0x01, 0x4e]),
            // event_id, 開始 (MJD 0xefd2 19:30:00)、長さ 1:15:00、実行状態 0、記述子 14 バイト
            Buffer.from([0x84, 0xfb, 0xef, 0xd2, 0x19, 0x30, 0x00, 0x01, 0x15, 0x00, 0x00, 0x0e]),
            Buffer.from([0x4d, 0x04, 0x6a, 0x70, 0x6e, 0x00]), // 短形式イベント
            Buffer.from([0xc1, 0x01, 0x84]), // コピー制御 (SIT には入れない)
            Buffer.from([0x54, 0x03, 0x82, 0xff, 0xa0]), // 内容
        ]),
    );
const nitWithTsInfo = () =>
    section(0x40, 32480, 0, Buffer.concat([Buffer.from([0xf0, 0x00, 0xf0, 0x0d, 0x7e, 0xe0, 0x7e, 0xe0, 0xf0, 0x05]), Buffer.from([0xcd, 0x03, 0x03, 0x42, 0x23])]));

const sitTracker = () => {
    const si = new DlnaSiTracker(SERVICE);
    si.feed(Buffer.concat([packets(0, pat(0x1f0)), packets(0x1f0, pmt()), packets(0x11, sdtWithService()), packets(0x10, nitWithTsInfo()), packets(0x12, eitPresent())]), SIT_NOW);
    return si;
};

test('SIT: Panasonic の実物と同じ構造 (table_id 0x7f、送出情報の 0x63/0xc2/0xcd、サービスのループに 0xc3/0x48 と番組の記述子)', () => {
    const sit = sitTracker().buildSit(SIT_NOW + 1000);
    assert.equal(crc32Mpeg(sit), 0);
    assert.equal(sit[0], 0x7f);
    assert.deepEqual([...sit.subarray(3, 10)], [0xff, 0xff, 0xc1, 0x00, 0x00, 0xf0, sit[9]]); // 予約・版 0・現在有効・セクション 0/0
    assert.equal(((sit[1] & 0xf) << 8 | sit[2]) + 3, sit.length);
    const transmissionLength = ((sit[8] & 0xf) << 8) | sit[9];
    const tags = bytes => {
        const out = [];
        for (let q = 0; q + 2 <= bytes.length; q += 2 + bytes[q + 1]) out.push(bytes[q]);
        return out;
    };
    const transmission = sit.subarray(10, 10 + transmissionLength);
    assert.deepEqual(tags(transmission), [0x63, 0xc2, 0xcd]);
    assert.ok(transmission.includes(Buffer.from('JPNTB', 'latin1'))); // ネットワーク識別: 国 JPN、種別 TB (地上波)、ネットワーク ID 0x7ee0
    assert.equal(transmission.readUInt16BE(transmission.indexOf(Buffer.from('JPNTB')) + 5), 0x7ee0);
    const pos = 10 + transmissionLength;
    assert.equal((sit[pos] << 8) | sit[pos + 1], SERVICE);
    const loop = sit.subarray(pos + 4, pos + 4 + (((sit[pos + 2] & 0xf) << 8) | sit[pos + 3]));
    assert.deepEqual(tags(loop), [0xc3, 0x48, 0x4d, 0x54]); // コピー制御 (0xc1) は PMT にあるので入れない
    // 0xc3: 版 0、番組の開始時刻 (MJD 0xefd2 19:30:00)、長さ 1:15:00
    assert.deepEqual([...loop.subarray(2, 2 + 9)], [0x00, 0xef, 0xd2, 0x19, 0x30, 0x00, 0x01, 0x15, 0x00]);
});

test('SIT は、現在の番組を 30 秒以内に受け取っていないときは作らない。PAT のプログラム 0 は SIT の PID になる', () => {
    const si = sitTracker();
    assert.equal(si.buildSit(SIT_NOW + 31_000), null);
    const prefix = si.buildSitPrefix(SIT_NOW + 1000);
    assert.deepEqual([...new Set(pidsOf(prefix))], [0x0, 0x1f0, 0x1f]);
    const patSection = readSections(prefix.subarray(0, 188))[0];
    assert.equal(crc32Mpeg(patSection), 0);
    assert.deepEqual([...patSection.subarray(8, 16)], [0x00, 0x00, 0xe0, 0x1f, SERVICE >> 8, SERVICE & 0xff, 0xe1, 0xf0]);
});

test('SIT 形式: NIT・SDT・EIT・時刻・BIT・CDT のパケットを取り除き、PAT を付け替え、映像は触らない', () => {
    const video = Buffer.alloc(188, 0xaa);
    video[0] = 0x47;
    video[1] = 0x01;
    video[2] = 0x00;
    const counters = new Map();
    const rewriter = new DlnaSiRewriter(SERVICE, counters, true);
    const input = Buffer.concat([
        video,
        packets(0x10, nitWithTsInfo()),
        packets(0x11, sdtWithService()),
        packets(0x12, eitPresent()),
        packets(0x14, Buffer.from([0x70, 0x70, 0x05, 0xef, 0xd2, 0x19, 0x30, 0x00])),
        packets(0x24, section(0xc4, 1, 0, Buffer.alloc(10))),
        packets(0, pat(0x1f0)),
        video,
    ]);
    const output = rewriter.process(input);
    const pids = pidsOf(output);
    assert.deepEqual([...new Set(pids)].sort((a, b) => a - b), [0x0, 0x100]);
    assert.equal(pids.filter(pid => pid === 0x100).length, 2);
    const patSection = readSections(Buffer.concat(pids.map((pid, i) => (pid === 0 ? output.subarray(i * 188, (i + 1) * 188) : Buffer.alloc(0)))))[0];
    assert.equal(crc32Mpeg(patSection), 0);
    assert.equal(((patSection[10] & 0x1f) << 8) | patSection[11], 0x1f);
});
