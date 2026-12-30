const assert = require('node:assert/strict');
const { test } = require('node:test');
const { Readable } = require('node:stream');
const { arrivalTimestamp, createTtsLayout, mapTtsRange, TtsTransform } = require('../../dist/model/dlna/server/DlnaTtsFile');
const DlnaMediaStreamer = require('../../dist/model/dlna/server/DlnaMediaStreamer').default;
const DlnaStreamLimiter = require('../../dist/model/dlna/server/DlnaStreamLimiter').default;

const packets = 10;
const source = Buffer.alloc(packets * 188);
for (let i = 0; i < packets; i++) {
    source[i * 188] = 0x47;
    source.fill(i + 1, i * 188 + 4, (i + 1) * 188);
}

const convert = (buffer, layout, start, end, chunk = 1000) => {
    const mapped = mapTtsRange(start, end);
    const t = new TtsTransform(layout.bitrate, mapped);
    const parts = [];
    return new Promise((resolve, reject) => {
        t.on('data', d => parts.push(d));
        t.on('end', () => resolve(Buffer.concat(parts)));
        t.on('error', reject);
        for (let o = mapped.start; o <= mapped.end; o += chunk) t.write(buffer.subarray(o, Math.min(o + chunk, mapped.end + 1)));
        t.end();
    });
};

test('寸法: 188 バイト未満の端数は捨て、ビットレートは長さから決める', () => {
    const layout = createTtsLayout(188 * 10 + 50, 1000);
    assert.equal(layout.virtualSize, 1920);
    assert.equal(layout.bitrate, Math.round(((188 * 10 + 50) * 8000) / 1000));
    assert.equal(createTtsLayout(1880, 0).bitrate, 20_000_000);
});

test('到着時刻は同じ番号なら常に同じで、30 bit に収まり、単調に増える', () => {
    assert.equal(arrivalTimestamp(0, 8_000_000), 0);
    assert.equal(arrivalTimestamp(1000, 8_000_000), arrivalTimestamp(1000, 8_000_000));
    assert.ok(arrivalTimestamp(2, 8_000_000) > arrivalTimestamp(1, 8_000_000));
    assert.ok(arrivalTimestamp(60_000_000, 1_000) < 0x40000000);
});

test('全体の変換: 192 バイト単位で、先頭 4 バイトがタイムスタンプ、残りが元のパケット', async () => {
    const layout = createTtsLayout(source.length, 1000);
    const out = await convert(source, layout, 0, layout.virtualSize - 1);
    assert.equal(out.length, packets * 192);
    for (let i = 0; i < packets; i++) {
        assert.equal(out.readUInt32BE(i * 192), arrivalTimestamp(i, layout.bitrate));
        assert.ok(out.subarray(i * 192 + 4, (i + 1) * 192).equals(source.subarray(i * 188, (i + 1) * 188)));
    }
});

test('Range の変換は、全体の変換の同じ範囲と一致する (パケットの途中から始まり途中で終わる)', async () => {
    const layout = createTtsLayout(source.length, 1000);
    const full = await convert(source, layout, 0, layout.virtualSize - 1);
    for (const [s, e] of [[0, 0], [5, 400], [191, 192], [300, 1500], [1919, 1919], [1000, 1919]]) {
        const part = await convert(source, layout, s, e, 77);
        assert.ok(part.equals(full.subarray(s, e + 1)), `${s}-${e}`);
    }
});

test('同期バイトが無いファイルはエラーにする', async () => {
    const bad = Buffer.alloc(188 * 2);
    const layout = createTtsLayout(bad.length, 1000);
    await assert.rejects(convert(bad, layout, 0, layout.virtualSize - 1));
});

const makeRes = () => {
    const chunks = [];
    const { Writable } = require('node:stream');
    const res = new Writable({ write(c, _e, cb) { chunks.push(c); cb(); } });
    res.headers = {};
    res.setHeader = (k, v) => { res.headers[k.toLowerCase()] = String(v); };
    res.statusCode = 0;
    res.headersSent = false;
    return { res, chunks };
};

const streamer = filePath => new DlnaMediaStreamer({
    library: { findItem: async () => ({ filePath, durationMs: 1000 }) },
    limiter: new DlnaStreamLimiter(2),
    fileSystem: {
        stat: async () => ({ size: source.length, isFile: () => true }),
        createReadStream: (_p, o) => Readable.from([source.subarray(o?.start ?? 0, (o?.end ?? source.length - 1) + 1)]),
    },
});

const serve = async (filePath, tts, range) => {
    const { res, chunks } = makeRes();
    const done = new Promise(r => res.on('finish', r));
    await streamer(filePath).serveMedia({ headers: range ? { range } : {}, method: 'GET' }, res, 1, tts);
    if (res.statusCode !== 404) await done;
    return { res, body: Buffer.concat(chunks) };
};

test('serveMedia (.m2ts): 仮想サイズ・MIME・PN を返し、Range は 206 と Content-Range の仮想バイトで返す', async () => {
    const whole = await serve('/rec/1.ts', true);
    assert.equal(whole.res.statusCode, 200);
    assert.equal(whole.res.headers['content-type'], 'video/vnd.dlna.mpeg-tts');
    assert.equal(whole.res.headers['content-length'], String(packets * 192));
    assert.match(whole.res.headers['contentfeatures.dlna.org'], /DLNA\.ORG_PN=MPEG_TS_JP_T/);
    assert.equal(whole.body.length, packets * 192);
    const part = await serve('/rec/1.ts', true, 'bytes=200-399');
    assert.equal(part.res.statusCode, 206);
    assert.equal(part.res.headers['content-range'], `bytes 200-399/${packets * 192}`);
    assert.ok(part.body.equals(whole.body.subarray(200, 400)));
    const bad = await serve('/rec/1.ts', true, `bytes=${packets * 192}-`);
    assert.equal(bad.res.statusCode, 416);
});

test('serveMedia: MP4 の .m2ts は 404、従来の .ts は 188 バイトのまま', async () => {
    assert.equal((await serve('/rec/1.mp4', true)).res.statusCode, 404);
    const plain = await serve('/rec/1.ts', false);
    assert.equal(plain.res.headers['content-length'], String(source.length));
    assert.equal(plain.res.headers['content-type'], 'video/mpeg');
});
