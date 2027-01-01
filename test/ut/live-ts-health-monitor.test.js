const { test } = require('node:test');
const assert = require('node:assert/strict');
const Monitor = require('../../dist/model/service/stream/health/LiveTsHealthMonitor').default;

function packet(pid, cc, data, flags = 0) {
    const p = Buffer.alloc(188, 0xff);
    p[0] = 0x47; p[1] = (pid >> 8) | (data ? 0x40 : 0); p[2] = pid & 255; p[3] = 0x10 | cc | flags;
    if (data) { p[4] = 0; Buffer.from(data).copy(p, 5); }
    return p;
}
function tables(audio = true) {
    const pat = [0, 0xb0, 13, 0, 1, 0xc1, 0, 0, 0, 1, 0xe1, 0, 0, 0, 0, 0];
    const entries = [0x1b, 0xe1, 1, 0xf0, 0];
    if (audio) entries.push(0x0f, 0xe1, 2, 0xf0, 0);
    const len = 13 + entries.length;
    const pmt = [2, 0xb0, len, 0, 1, 0xc1, 0, 0, 0xe1, 1, 0xf0, 0, ...entries, 0, 0, 0, 0];
    return [packet(0, 0, pat), packet(256, 0, pmt), packet(257, 0)];
}
test('パケット透過と状態・異常遷移', () => {
    let now = 0; const m = new Monitor(1, () => now); const issues = []; const output = [];
    m.on('issue', e => issues.push(e.code)); m.on('data', b => output.push(b));
    const input = Buffer.concat(tables()); m.write(input);
    assert.deepEqual(Buffer.concat(output), input); assert.equal(m.getSnapshot().videoPid, 257);
    assert.deepEqual(m.getSnapshot().audioPids, [258]); assert.deepEqual(issues, []);
    now = 3100; m.write(packet(257, 3)); assert.equal(m.getSnapshot().ccErrors, 1);
    const tei = packet(257, 4); tei[1] |= 0x80; m.write(tei); assert.equal(m.getSnapshot().teiErrors, 1);
    m.write(packet(257, 5, null, 0x80)); now = 3900; m.write(packet(257, 6, null, 0x80)); now = 4700; m.write(packet(257, 7, null, 0x80));
    assert.equal(issues.includes('SOURCE_SCRAMBLED'), false);
    now = 5100; m.write(packet(257, 8, null, 0x80)); m.checkHealth(); assert.ok(issues.includes('SOURCE_SCRAMBLED'));
    m.write(Buffer.concat(tables(false))); m.checkHealth(); assert.ok(issues.includes('SOURCE_NO_AUDIO'));
    m.destroy();
});
test('タイマーで無データを検出', () => {
    let now = 0; const m = new Monitor(1, () => now); const codes = []; m.on('issue', e => codes.push(e.code));
    now = 3000; m.checkHealth(); assert.deepEqual(codes, ['SOURCE_STALLED']);
    now = 10000; m.checkHealth(); assert.ok(codes.includes('SOURCE_NO_DATA')); m.destroy();
});
test('下流の詰まり中は受信停止と判定せず、解消後の無データを検出する', async () => {
    let now = 0; const m = new Monitor(1, () => now); const codes = [];
    m.on('issue', e => codes.push(e.code));
    m.write(Buffer.alloc(65536, 0x47));
    now = 11000; m.checkHealth();
    assert.equal(codes.includes('SOURCE_STALLED'), false);
    assert.equal(codes.includes('SOURCE_NO_DATA'), false);
    m.resume(); await new Promise(resolve => setImmediate(resolve));
    now = 13999; m.checkHealth(); assert.equal(codes.includes('SOURCE_STALLED'), false);
    now = 14000; m.checkHealth(); assert.equal(codes.includes('SOURCE_STALLED'), true);
    now = 21000; m.checkHealth(); assert.equal(codes.includes('SOURCE_NO_DATA'), true);
    m.destroy();
});
test('下流が書き込み待ちで監視内のバッファが空でも受信停止と判定しない', async () => {
    const { Writable } = require('node:stream');
    let now = 0; const m = new Monitor(1, () => now); const codes = [];
    let releaseWrite;
    const destination = new Writable({
        highWaterMark: 1,
        write(_chunk, _encoding, callback) { releaseWrite = callback; },
    });
    m.on('issue', e => codes.push(e.code));
    m.pipe(destination); m.write(Buffer.from([0x47]));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(m.isPaused(), true);
    assert.equal(m.readableLength, 0);
    assert.equal(m.writableLength, 0);
    now = 11000; m.checkHealth();
    assert.equal(codes.includes('SOURCE_STALLED'), false);
    assert.equal(codes.includes('SOURCE_NO_DATA'), false);
    releaseWrite(); await new Promise(resolve => setImmediate(resolve));
    now = 14000; m.checkHealth(); assert.equal(codes.includes('SOURCE_STALLED'), true);
    m.destroy(); destination.destroy();
});
test('受信元の接続前にエンコーダの準備が長引いても受信停止を通知しない', () => {
    let now = 0; const m = new Monitor(1, () => now, true); const codes = [];
    m.on('issue', e => codes.push(e.code));
    now = 20000; m.checkHealth(); assert.deepEqual(codes, []);
    const { PassThrough } = require('node:stream');
    const source = new PassThrough(); source.pipe(m); m.resume();
    now = 23000; m.checkHealth(); assert.deepEqual(codes, ['SOURCE_STALLED']);
    source.destroy(); m.destroy();
});
test('選局直後の CC、重複、adaptation-only、discontinuity を許容する', () => {
    let now = 0; const m = new Monitor(1, () => now); m.resume();
    m.write(Buffer.concat([packet(300, 0), packet(300, 4), packet(300, 5)]));
    assert.equal(m.getSnapshot().ccErrors, 0);
    now = 3000; m.write(packet(300, 6)); m.write(packet(300, 6));
    const adapt = packet(300, 12); adapt[3] = 0x20 | 12; adapt[4] = 183; adapt[5] = 0; m.write(adapt);
    m.write(packet(300, 7));
    const discontinuity = packet(300, 14); discontinuity[3] = 0x30 | 14; discontinuity[4] = 1; discontinuity[5] = 0x80; m.write(discontinuity);
    m.write(packet(300, 15)); assert.equal(m.getSnapshot().ccErrors, 0);
    m.write(packet(300, 15)); m.write(packet(300, 15)); m.write(packet(300, 15)); assert.equal(m.getSnapshot().ccErrors, 2);
    m.destroy();
});
test('CC 多発を一度だけ通知し、窓から消えると解消する', () => {
    let now = 3000; const m = new Monitor(1, () => now); const issues = [], resolved = [];
    m.resume(); m.on('issue', e => issues.push(e.code)); m.on('resolved', e => resolved.push(e.code));
    m.write(Buffer.concat([packet(300, 0), packet(300, 1), packet(300, 2)])); now = 6100;
    for (let i = 0; i < 8; i++) m.write(packet(300, (i * 2 + 4) % 16));
    m.checkHealth(); assert.equal(issues.filter(c => c === 'SOURCE_DROP_DETECTED').length, 1);
    now += 11000; m.checkHealth(); assert.ok(resolved.includes('SOURCE_DROP_DETECTED')); m.destroy();
});
test('分割チャンクを一切変更せず透過し PSI を解析する', () => {
    const m = new Monitor(1); const out = []; m.on('data', b => out.push(b));
    const data = Buffer.concat(tables());
    for (let i = 0; i < data.length; i += 17) m.write(data.subarray(i, i + 17));
    assert.deepEqual(Buffer.concat(out), data); assert.equal(m.getSnapshot().videoPid, 257); m.destroy();
});
test('PCR の飛びを記録し discontinuity は除外する', () => {
    let now = 0; const m = new Monitor(1, () => now); m.resume(); m.write(Buffer.concat(tables()));
    function pcrPacket(cc, base, discontinuity = false) {
        const p = packet(257, cc); p[3] = 0x30 | cc; p[4] = 7; p[5] = 0x10 | (discontinuity ? 0x80 : 0);
        p[6] = Math.floor(base / 33554432); p[7] = Math.floor(base / 131072) & 255;
        p[8] = Math.floor(base / 512) & 255; p[9] = Math.floor(base / 2) & 255;
        p[10] = ((base % 2) << 7) | 0x7e; p[11] = 0; return p;
    }
    m.write(pcrPacket(1, 0)); m.write(pcrPacket(2, 180000));
    assert.equal(m.getSnapshot().pcrDiscontinuities, 1);
    m.write(pcrPacket(3, 900000, true)); assert.equal(m.getSnapshot().pcrDiscontinuities, 1); m.destroy();
});
test('PSI セクションが TS パケット境界で分割されても組み立てる', () => {
    const m = new Monitor(1); m.resume(); const [pat, pmt] = tables();
    const part = packet(256, 0); part[1] |= 0x40; part[3] = 0x30; part[4] = 175; part[5] = 0;
    pmt.subarray(4, 12).copy(part, 180);
    const rest = packet(256, 1); pmt.subarray(12, 32).copy(rest, 4);
    m.write(Buffer.concat([pat, part, rest])); assert.equal(m.getSnapshot().videoPid, 257);
    assert.deepEqual(m.getSnapshot().audioPids, [258]); m.destroy();
});
test('映像のみスクランブルされ音声が正常でも検出する', () => {
    let now = 0; const m = new Monitor(1, () => now); m.resume(); const issues = [], resolved = [];
    m.on('issue', e => issues.push(e.code)); m.on('resolved', e => resolved.push(e.code)); m.write(Buffer.concat(tables()));
    for (let n = 0; n <= 3; n++) { now = n * 700; m.write(packet(257, n + 1, null, 0x80)); m.write(packet(258, n)); }
    m.checkHealth(); assert.equal(issues.filter(x => x === 'SOURCE_SCRAMBLED').length, 1);
    m.write(packet(257, 5)); m.checkHealth(); assert.ok(resolved.includes('SOURCE_SCRAMBLED')); m.destroy();
});
test('対象サービスが PAT から消えると PMT 情報を破棄する', () => {
    const m = new Monitor(1); m.resume(); m.write(Buffer.concat(tables()));
    const [pat] = tables(); pat[13] = 0; pat[14] = 2; pat[10] = 0xc3;
    m.write(pat); assert.equal(m.getSnapshot().videoPid, null); assert.deepEqual(m.getSnapshot().audioPids, []); m.destroy();
});
test('映像欠落中の PMT 更新で通知を繰り返さない', () => {
    let now = 0; const m = new Monitor(1, () => now); m.resume(); const issues = [];
    m.on('issue', e => issues.push(e.code)); m.write(Buffer.concat(tables())); now = 4000;
    const pmt = tables()[1]; m.write(pmt); m.checkHealth(); m.write(pmt); m.checkHealth(); m.write(pmt); m.checkHealth();
    assert.equal(issues.filter(x => x === 'SOURCE_NO_VIDEO').length, 1); m.destroy();
});
test('複数節 PAT は全節を受けるまで対象サービスの消失を確定しない', () => {
    const m = new Monitor(1); m.resume(); m.write(Buffer.concat(tables()));
    const [one] = tables(); one[10] = 0xc3; one[11] = 0; one[12] = 1; one[14] = 2;
    m.write(one); assert.equal(m.getSnapshot().videoPid, 257);
    const two = Buffer.from(one); two[11] = 1; m.write(two);
    assert.equal(m.getSnapshot().videoPid, null); m.destroy();
});
test('PCR PID の切替後は前 PID の PCR と比較しない', () => {
    const m = new Monitor(1); m.resume(); m.write(Buffer.concat(tables()));
    function pcr(pid, value) {
        const p = packet(pid, 1); p[3] = 0x31; p[4] = 7; p[5] = 0x10;
        p[6] = Math.floor(value / 33554432); p[7] = Math.floor(value / 131072) & 255;
        p[8] = Math.floor(value / 512) & 255; p[9] = Math.floor(value / 2) & 255;
        p[10] = ((value % 2) << 7) | 0x7e; p[11] = 0; return p;
    }
    m.write(pcr(257, 0)); const pmt = tables()[1]; pmt[13] = 0xe1; pmt[14] = 2; m.write(pmt);
    m.write(pcr(258, 900000)); assert.equal(m.getSnapshot().pcrDiscontinuities, 0); m.destroy();
});

test('選局直後と単発の TEI は異常にせず、継続したときだけ通知する', () => {
    let now = 0; const m = new Monitor(1, () => now); m.resume(); const issues = []; m.on('issue', e => issues.push(e));
    const tei = () => { const p = packet(257, 4); p[1] |= 0x80; return p; };
    for (let i = 0; i < 20; i++) m.write(tei());
    now = 4000; m.write(tei());
    assert.equal(issues.filter(e => e.detail.includes('TEI')).length, 0);
    for (let i = 0; i < 9; i++) m.write(tei());
    assert.equal(issues.filter(e => e.detail.includes('TEI')).length, 1);
    assert.equal(m.getSnapshot().teiErrors, 30);
    m.destroy();
});
