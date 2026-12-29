'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const test = require('node:test');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const TsServiceFilter = require('../../dist/util/TsServiceFilter').default;
const MirakurunBackendProvider = require('../../dist/model/backend/MirakurunBackendProvider').default;
const { mpegCrc32 } = require('../../dist/util/TsServiceFilter');

/** 188 バイトの TS パケットを作る (payload は 0xFF 埋め) */
const packet = (pid, payload, { pusi = false, counter = 0 } = {}) => {
    const buf = Buffer.alloc(188, 0xff);
    buf[0] = 0x47;
    buf[1] = (pusi ? 0x40 : 0) | ((pid >> 8) & 0x1f);
    buf[2] = pid & 0xff;
    buf[3] = 0x10 | (counter & 0x0f);
    payload.copy(buf, 4);
    return buf;
};

const withCrc = body => {
    const out = Buffer.concat([body, Buffer.alloc(4)]);
    out.writeUInt32BE(mpegCrc32(out.subarray(0, out.length - 4)), out.length - 4);
    return out;
};

const pat = programs => {
    const entries = Buffer.alloc(programs.length * 4);
    programs.forEach(([program, pid], i) => {
        entries.writeUInt16BE(program, i * 4);
        entries.writeUInt16BE(0xe000 | pid, i * 4 + 2);
    });
    const head = Buffer.from([0x00, 0xb0, 0, 0x7f, 0x01, 0xc1, 0x00, 0x00]);
    head.writeUInt16BE(0xb000 | (5 + entries.length + 4), 1);
    return packet(0, Buffer.concat([Buffer.from([0]), withCrc(Buffer.concat([head, entries]))]), { pusi: true });
};

const pmt = (program, pmtPid, pcrPid, esList) => {
    const es = Buffer.alloc(esList.length * 5);
    esList.forEach(([type, pid], i) => {
        es[i * 5] = type;
        es.writeUInt16BE(0xe000 | pid, i * 5 + 1);
        es.writeUInt16BE(0xf000, i * 5 + 3);
    });
    const head = Buffer.from([0x02, 0xb0, 0, 0, 0, 0xc1, 0x00, 0x00, 0xe0, 0, 0xf0, 0x00]);
    head.writeUInt16BE(0xb000 | (9 + es.length + 4), 1);
    head.writeUInt16BE(program, 3);
    head.writeUInt16BE(0xe000 | pcrPid, 8);
    return packet(pmtPid, Buffer.concat([Buffer.from([0]), withCrc(Buffer.concat([head, es]))]), { pusi: true });
};

const es = (pid, mark) => packet(pid, Buffer.from(mark));

/** 2 サービス (HD: 1024、ワンセグ: 1032) を持つ TS */
const buildTs = () => {
    const parts = [
        pat([
            [1024, 0x100],
            [1032, 0x200],
        ]),
        pmt(1024, 0x100, 0x111, [
            [0x02, 0x111],
            [0x0f, 0x112],
        ]),
        pmt(1032, 0x200, 0x211, [
            [0x1b, 0x211],
            [0x0f, 0x212],
        ]),
    ];
    for (let i = 0; i < 20; i++) {
        parts.push(
            es(0x111, 'HDV'),
            es(0x112, 'HDA'),
            es(0x211, 'ONV'),
            es(0x212, 'ONA'),
            es(0x1fff, 'NUL'),
            es(0x12, 'EIT'),
        );
        if (i % 7 === 0)
            parts.push(
                pat([
                    [1024, 0x100],
                    [1032, 0x200],
                ]),
            );
    }
    return Buffer.concat(parts);
};

const run = async (input, serviceId, chunkSize, preserveBroadcastSi = false) => {
    const filter = new TsServiceFilter(serviceId, false, preserveBroadcastSi);
    const chunks = [];
    filter.on('data', chunk => chunks.push(chunk));
    const reader = Readable.from(
        (function* () {
            for (let i = 0; i < input.length; i += chunkSize) yield input.subarray(i, i + chunkSize);
        })(),
    );
    await new Promise((resolve, reject) => {
        reader.pipe(filter).on('end', resolve).on('error', reject);
        filter.resume();
    });
    return { out: Buffer.concat(chunks), filter };
};

const pidsOf = (buf, size = 188, prefix = 0) => {
    const pids = new Set();
    for (let i = 0; i + size <= buf.length; i += size)
        pids.add(((buf[i + prefix + 1] & 0x1f) << 8) | buf[i + prefix + 2]);
    return pids;
};

test('指定したサービスだけを残す: 他のサービス・EIT・ヌルを捨て、PAT はそのサービス 1 つにする', async () => {
    const { out } = await run(buildTs(), 1024, 188 * 7);
    assert.deepEqual(
        [...pidsOf(out)].sort((a, b) => a - b),
        [0, 0x100, 0x111, 0x112],
    );
    assert.equal(out.length % 188, 0);
    // PAT は 1 サービスだけで、CRC が正しい
    const patPackets = [];
    for (let i = 0; i < out.length; i += 188)
        if ((((out[i + 1] & 0x1f) << 8) | out[i + 2]) === 0) patPackets.push(out.subarray(i, i + 188));
    assert.ok(patPackets.length >= 1);
    for (const p of patPackets) {
        const section = p.subarray(5, 5 + 3 + (((p[6] & 0x0f) << 8) | p[7]));
        assert.equal(section.length, 16);
        assert.equal(section.readUInt16BE(8), 1024);
        assert.equal(section.readUInt16BE(10) & 0x1fff, 0x100);
        assert.equal(mpegCrc32(section), 0);
    }
});

test('もう 1 つのサービス (ワンセグ側) も選べる', async () => {
    const { out } = await run(buildTs(), 1032, 1000);
    assert.deepEqual(
        [...pidsOf(out)].sort((a, b) => a - b),
        [0, 0x200, 0x211, 0x212],
    );
});

test('番組情報・局情報・時刻を解析する用途だけ放送 SI PID を残せる', async () => {
    const input = Buffer.concat([
        buildTs(),
        ...[0x10, 0x11, 0x14, 0x26, 0x27].map(pid => packet(pid, Buffer.from([pid & 0xff]))),
    ]);
    const { out } = await run(input, 1024, 188 * 7, true);
    assert.deepEqual(
        [...pidsOf(out)].sort((a, b) => a - b),
        [0, 0x10, 0x11, 0x12, 0x14, 0x26, 0x27, 0x100, 0x111, 0x112],
    );
});

test('チャンクの切れ目が 188 バイトの境界と一致しなくても、結果は同じ', async () => {
    const base = (await run(buildTs(), 1024, 188 * 1000)).out;
    for (const size of [1, 7, 187, 189, 500, 4097]) {
        const { out } = await run(buildTs(), 1024, size);
        assert.equal(Buffer.compare(out, base), 0, `chunk ${size}`);
    }
});

test('192 バイト (BDAV) は、先頭 4 バイトを保ったまま同じように絞る', async () => {
    const ts = buildTs();
    const bdav = Buffer.alloc((ts.length / 188) * 192);
    for (let i = 0; i < ts.length / 188; i++) {
        bdav.writeUInt32BE(0x1000 + i, i * 192);
        ts.copy(bdav, i * 192 + 4, i * 188, (i + 1) * 188);
    }
    const { out } = await run(bdav, 1024, 1920 + 5);
    assert.equal(out.length % 192, 0);
    assert.deepEqual(
        [...pidsOf(out, 192, 4)].sort((a, b) => a - b),
        [0, 0x100, 0x111, 0x112],
    );
    // ES のパケットは元の時刻プレフィックスを保つ
    assert.equal(out.readUInt32BE(192 * 1) >= 0x1000, true);
});

test('指定のサービスが PAT に無いときは、データを変えずに流す', async () => {
    const input = buildTs();
    const { out, filter } = await run(input, 9999, 188 * 5);
    assert.equal(filter.isPassthrough, true);
    assert.equal(Buffer.compare(out, input), 0);
});

test('PAT が来ないデータ (TS でない) は、そのまま流す', async () => {
    const input = Buffer.alloc(188 * 20, 0x11);
    const { out, filter } = await run(input, 1024, 1000);
    assert.equal(filter.isPassthrough, true);
    assert.equal(Buffer.compare(out, input), 0);
});

const hasFfmpeg =
    cp.spawnSync('ffmpeg', ['-version']).status === 0 && cp.spawnSync('ffprobe', ['-version']).status === 0;

test(
    'ffmpeg で作った実物の 2 サービス TS でも、選んだサービスだけの 1 番組になり、映像が復号できる',
    { skip: hasFfmpeg === false },
    async () => {
        const made = cp.spawnSync(
            'ffmpeg',
            [
                '-v',
                'error',
                '-f',
                'lavfi',
                '-i',
                'testsrc=size=640x360:rate=30:duration=3',
                '-f',
                'lavfi',
                '-i',
                'sine=frequency=440:duration=3',
                '-f',
                'lavfi',
                '-i',
                'testsrc2=size=320x180:rate=15:duration=3',
                '-f',
                'lavfi',
                '-i',
                'sine=frequency=880:duration=3',
                '-map',
                '0',
                '-map',
                '1',
                '-map',
                '2',
                '-map',
                '3',
                '-program',
                'program_num=1024:title=HD:st=0:st=1',
                '-program',
                'program_num=1032:title=oneseg:st=2:st=3',
                '-c:v',
                'mpeg2video',
                '-b:v',
                '2M',
                '-c:a',
                'mp2',
                '-f',
                'mpegts',
                'pipe:1',
            ],
            { maxBuffer: 1 << 26 },
        );
        assert.equal(made.status, 0);
        for (const [service, width] of [
            [1024, 640],
            [1032, 320],
        ]) {
            const { out } = await run(made.stdout, service, 3000);
            const probe = cp.spawnSync(
                'ffprobe',
                ['-v', 'error', '-show_programs', '-show_streams', '-of', 'json', '-i', 'pipe:0'],
                { input: out, maxBuffer: 1 << 24 },
            );
            const json = JSON.parse(probe.stdout.toString());
            assert.equal(json.programs.length, 1, `service ${service}`);
            assert.equal(json.programs[0].program_id, service);
            const video = json.streams.filter(stream => stream.codec_type === 'video');
            assert.equal(video.length, 1);
            assert.equal(video[0].width, width);
            // 実際に復号できる
            const decode = cp.spawnSync(
                'ffmpeg',
                ['-v', 'error', '-i', 'pipe:0', '-map', '0:v:0', '-frames:v', '10', '-f', 'null', '-'],
                { input: out },
            );
            assert.equal(decode.status, 0, decode.stderr.toString());
        }
    },
);

test('偽 Mirakurun の物理チャンネル TS に複数サービスがあっても本編サービスだけへ絞れる', async () => {
    const physicalTs = buildTs();
    const provider = new MirakurunBackendProvider(
        { getClient: () => ({ getChannelStream: async () => Readable.from([physicalTs]) }) },
        { getConfig: () => ({ tunerServerType: 'mirakurun' }) },
    );
    const stream = await provider.getChannelStream({
        channelType: 'GR',
        channel: '27',
        priority: 3,
        decode: true,
        purpose: 'record',
    });
    const chunks = [];
    const filter = new TsServiceFilter(1024);
    await new Promise((resolve, reject) => {
        stream.pipe(filter).on('data', chunk => chunks.push(chunk)).on('end', resolve).on('error', reject);
    });
    assert.deepEqual([...pidsOf(Buffer.concat(chunks))].sort((a, b) => a - b), [0, 0x100, 0x111, 0x112]);
});

test('厳格なサービス選択は指定サービスの PAT が無ければ全 TS を流さず失敗する', async () => {
    await assert.rejects(
        pipeline(Readable.from([buildTs()]), new TsServiceFilter(4096, true)),
        /TsServiceFilterServiceNotFound:4096/,
    );
});
