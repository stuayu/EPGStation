'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { PassThrough, Readable } = require('node:stream');
const { TsCrc32 } = require('aribts');
const { classifyServices, pickDefaultService, parseServiceId } = require('../../dist/util/ExternalServiceUtil');
const ExternalServiceProbe = require('../../dist/model/dlna/playback/ExternalServiceProbe').default;
const DlnaExternalStreamSourceFactory = require('../../dist/model/dlna/playback/DlnaExternalStreamSource').default;

const program = (id, name, streams) => ({ program_id: id, tags: name === null ? {} : { service_name: name }, streams });
const video = (width, height, codec = 'mpeg2video') => ({ codec_type: 'video', codec_name: codec, width, height });
const audio = () => ({ codec_type: 'audio', codec_name: 'aac' });

const makeSdtSample = (serviceId, serviceName = 'NHK MAIN') => {
    const aribText = text => Buffer.concat([Buffer.from([0x1b, 0x28, 0x4a]), Buffer.from(text, 'ascii')]);
    const provider = aribText('NHK');
    const name = aribText(serviceName);
    const descriptorBody = Buffer.concat([
        Buffer.from([0x01, provider.length]),
        provider,
        Buffer.from([name.length]),
        name,
    ]);
    const descriptor = Buffer.concat([Buffer.from([0x48, descriptorBody.length]), descriptorBody]);
    const row = Buffer.alloc(5);
    row.writeUInt16BE(serviceId, 0);
    row[2] = 0xfc;
    row.writeUInt16BE(0x8000 | descriptor.length, 3);
    const sdtHeader = Buffer.alloc(8);
    sdtHeader.writeUInt16BE(0x7e87, 0);
    sdtHeader[2] = 0xc1;
    sdtHeader.writeUInt16BE(0x7e87, 5);
    sdtHeader[7] = 0xff;
    const body = Buffer.concat([sdtHeader, row, descriptor]);
    const sectionLength = body.length + 4;
    const sectionHeader = Buffer.from([0x42, 0xb0 | ((sectionLength >> 8) & 0x0f), sectionLength & 0xff]);
    const withoutCrc = Buffer.concat([sectionHeader, body]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(TsCrc32.calc(withoutCrc) >>> 0, 0);
    const packet = Buffer.alloc(188, 0xff);
    packet[0] = 0x47;
    packet[1] = 0x40;
    packet[2] = 0x11;
    packet[3] = 0x10;
    packet[4] = 0;
    Buffer.concat([withoutCrc, crc]).copy(packet, 5);
    return packet;
};

class StubExternalServiceProbe extends ExternalServiceProbe {
    constructor(ffprobeResult, factory) {
        super({ getConfig: () => ({ ffprobe: 'unused' }) }, factory);
        this.ffprobeResult = ffprobeResult;
    }

    async runFfprobe() {
        return this.ffprobeResult;
    }
}

test('全サービスの録画: ワンセグ (320 幅以下・名前) を避け、最も大きい映像を既定にする', () => {
    const list = classifyServices({
        programs: [
            program(0x4438 + 8, 'ＮＨＫ総合１ワンセグ', [video(320, 180, 'h264'), audio()]),
            program(0x4438, 'ＮＨＫ総合１・仙台', [video(1440, 1080), audio(), audio()]),
            program(0x4439, 'ＮＨＫ総合２', [video(1280, 720), audio()]),
            program(0x4440, 'ラジオ', [audio()]),
            program(0x4441, 'データ', [{ codec_type: 'data' }]),
        ],
    });
    assert.deepEqual(
        list.services.map(s => [s.serviceId, s.kind]),
        [
            [0x4438, 'video'],
            [0x4439, 'video'],
            [0x4438 + 8, 'oneseg'],
            [0x4440, 'audio'],
        ],
    );
    assert.equal(list.defaultServiceId, 0x4438);
    assert.equal(list.services[0].audioCount, 2);
    assert.deepEqual(list.services[0].video, { codec: 'mpeg2video', width: 1440, height: 1080 });
});

test('ワンセグしか無い録画は、ワンセグを既定にする。サービスが無ければ null', () => {
    assert.equal(classifyServices({ programs: [program(1, null, [video(320, 240), audio()])] }).defaultServiceId, 1);
    assert.equal(pickDefaultService([]), null);
    for (const bad of [
        null,
        undefined,
        {},
        { programs: 'x' },
        { programs: [{}] },
        { programs: [{ program_id: 0, streams: [video(1, 1)] }] },
    ]) {
        assert.deepEqual(classifyServices(bad), { services: [], defaultServiceId: null });
    }
});

test('service クエリ: 未指定は undefined、1〜65535 の整数だけ通し、不正は null', () => {
    assert.equal(parseServiceId(undefined), undefined);
    assert.equal(parseServiceId(''), undefined);
    assert.equal(parseServiceId('16440'), 16440);
    assert.equal(parseServiceId(16440), 16440);
    for (const bad of ['0', '65536', '-1', '1.5', 'abc', '1e3', 0, 70000, 1.5, null, {}])
        assert.equal(parseServiceId(bad), null, String(bad));
});

test('放送局名は SDT の ARIB 文字列から復号し、ffprobe の制御文字列を使わない', async () => {
    const serviceId = 21505;
    const sample = makeSdtSample(serviceId);
    const ffprobeResult = {
        programs: [program(serviceId, '\u000eNHK\u000fAm9g\u000e1...', [video(1440, 1080), audio()])],
    };
    const streamed = new StubExternalServiceProbe(ffprobeResult, {
        create: async () => ({
            open: async () => Readable.from([sample]),
            durationSec: 1,
            supportsTimeSeek: false,
            isProtected: true,
        }),
    });
    const streamedList = await streamed.probe(1, 2, 3);
    assert.equal(streamedList.services[0].name, 'ＮＨＫ　ＭＡＩＮ');

    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'epg-external-service-'));
    const filePath = path.join(directory, 'recorded.ts');
    fs.writeFileSync(filePath, sample);
    try {
        const local = new StubExternalServiceProbe(ffprobeResult, {});
        const localList = await local.probeLocalFile(filePath);
        assert.equal(localList.services[0].name, 'ＮＨＫ　ＭＡＩＮ');
        assert.equal(fs.readFileSync(filePath).equals(sample), true);
    } finally {
        fs.rmSync(directory, { recursive: true, force: true });
    }
});

test('SDT が無い場合は ffprobe の制御文字列を捨ててサービス ID を表示する', async () => {
    const serviceId = 21505;
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'epg-external-service-'));
    const filePath = path.join(directory, 'recorded.ts');
    fs.writeFileSync(filePath, Buffer.alloc(188));
    try {
        const probe = new StubExternalServiceProbe(
            { programs: [program(serviceId, '\u000eNHK\u000fAm9g', [video(1440, 1080)])] },
            {},
        );
        const list = await probe.probeLocalFile(filePath);
        assert.equal(list.services[0].name, `サービス ${serviceId}`);
        assert.doesNotMatch(list.services[0].name, /[\u0000-\u001f\u007f-\u009f]/u);
    } finally {
        fs.rmSync(directory, { recursive: true, force: true });
    }
});

const hasFfmpeg =
    cp.spawnSync('ffmpeg', ['-version']).status === 0 && cp.spawnSync('ffprobe', ['-version']).status === 0;
const makeMultiTs = () =>
    cp.spawnSync(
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
    ).stdout;

test(
    'サービスの調査: 機器のデータの先頭を ffprobe に渡し、サービスの一覧と既定を返す (結果は覚える)',
    { skip: hasFfmpeg === false },
    async () => {
        const ts = makeMultiTs();
        let created = 0;
        const factory = {
            create: async (...args) => {
                created++;
                assert.deepEqual(args, [1, 2, 3, null]);
                return {
                    open: async () => Readable.from([ts]),
                    durationSec: 3,
                    supportsTimeSeek: false,
                    isProtected: true,
                };
            },
        };
        const probe = new ExternalServiceProbe({ getConfig: () => ({ ffprobe: 'ffprobe' }) }, factory);
        const list = await probe.probe(1, 2, 3);
        assert.deepEqual(
            list.services.map(s => [s.serviceId, s.kind, s.name]),
            [
                [1024, 'video', 'HD'],
                [1032, 'oneseg', 'oneseg'],
            ],
        );
        assert.equal(list.defaultServiceId, 1024);
        assert.deepEqual(await probe.probe(1, 2, 3), list);
        assert.equal(created, 1, '2 回目は覚えた結果を返し、機器へ再接続しない');
    },
);

test('サービスの調査: TS として読めないデータは、サービス無しの一覧を返す', { skip: hasFfmpeg === false }, async () => {
    const factory = {
        create: async () => ({
            open: async () => Readable.from([Buffer.alloc(5000, 7)]),
            durationSec: null,
            supportsTimeSeek: false,
            isProtected: false,
        }),
    };
    const list = await new ExternalServiceProbe({ getConfig: () => ({ ffprobe: 'ffprobe' }) }, factory).probe(1, 1, 1);
    assert.deepEqual(list, { services: [], defaultServiceId: null });
});

test(
    '外部入力の工場: service を指定すると、機器のデータをそのサービスだけに絞って返し、閉じると機器の接続も閉じる',
    { skip: hasFfmpeg === false },
    async () => {
        const ts = makeMultiTs();
        let aborted = false;
        const factory = new DlnaExternalStreamSourceFactory(
            {
                getPlaybackResource: async () => ({
                    status: 'ok',
                    url: 'http://192.168.0.5/a.ts',
                    location: 'http://192.168.0.5/d.xml',
                    mimeType: null,
                }),
                getPlaybackAvailability: async () => ({ status: 'available', reason: null, resources: [] }),
            },
            { serve: async () => {} },
            {
                stream: async (req, res) => {
                    req.once('aborted', () => {
                        aborted = true;
                    });
                    res.write(ts);
                    res.end();
                },
            },
        );
        const source = await factory.create(1, 2, 1, 1032);
        const chunks = [];
        for await (const chunk of await source.open(null)) chunks.push(chunk);
        const out = Buffer.concat(chunks);
        const probe = cp.spawnSync('ffprobe', ['-v', 'error', '-show_programs', '-of', 'json', '-i', 'pipe:0'], {
            input: out,
        });
        const programs = JSON.parse(probe.stdout.toString()).programs;
        assert.deepEqual(
            programs.map(p => p.program_id),
            [1032],
        );

        // 途中で閉じると、機器への接続 (中継) にも切断が伝わる
        const slow = await new DlnaExternalStreamSourceFactory(
            {
                getPlaybackResource: async () => ({
                    status: 'ok',
                    url: 'http://192.168.0.5/a.ts',
                    location: 'http://192.168.0.5/d.xml',
                    mimeType: null,
                }),
                getPlaybackAvailability: async () => ({ status: 'available', reason: null, resources: [] }),
            },
            { serve: async () => {} },
            {
                stream: async (req, res) => {
                    req.once('aborted', () => {
                        aborted = true;
                    });
                    res.write(ts);
                },
            },
        ).create(1, 2, 1, 1024);
        const stream = await slow.open(null);
        await new Promise(resolve => stream.once('data', resolve));
        stream.destroy();
        await new Promise(resolve => setTimeout(resolve, 50));
        assert.equal(aborted, true);
        void PassThrough;
    },
);
