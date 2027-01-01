const test = require('node:test');
const assert = require('node:assert/strict');
const UhdFrameDropTransform = require('../../dist/model/service/stream/util/UhdFrameDropTransform').default;
const StrUtil = require('../../dist/util/StrUtil').default;

const VIDEO = 0x100;

const packet = (pid, unitStart, cc, payload) => {
    const result = Buffer.alloc(188, 0xff);
    result[0] = 0x47;
    result[1] = (unitStart ? 0x40 : 0) | (pid >> 8);
    result[2] = pid & 0xff;
    const stuffing = 184 - payload.length;
    result[3] = (stuffing > 0 ? 0x30 : 0x10) | cc;
    if (stuffing > 0) {
        result[4] = stuffing - 1;
        if (stuffing > 1) result[5] = 0;
    }
    payload.copy(result, 188 - payload.length);
    return result;
};
const pat = packet(0, true, 0, Buffer.from('0000b00d0001c100000001f00000000000', 'hex'));
const pmt = packet(0x1000, true, 0, Buffer.from('0002b0120001c10000e100f00024e100f00000000000', 'hex'));

// SPS を組み立てる (階層数と解像度だけ意味を持つ)
const sps = (width, height, maxSubLayers = 3) => {
    let bits = '';
    const put = (value, length) => (bits += value.toString(2).padStart(length, '0'));
    const ue = value => {
        const code = (value + 1).toString(2);
        bits += '0'.repeat(code.length - 1) + code;
    };
    put(0, 4);
    put(maxSubLayers, 3); // 階層数 - 1
    put(1, 1);
    bits += '1'.repeat(96);
    if (maxSubLayers > 0) {
        put(0, maxSubLayers * 2);
        put(0, (8 - maxSubLayers) * 2);
    }
    ue(0);
    ue(1);
    ue(width);
    ue(height);
    bits += '1';
    while (bits.length % 8) bits += '0';
    const bytes = Buffer.from(bits.match(/.{8}/g).map(b => parseInt(b, 2)));
    const escaped = [];
    for (const byte of bytes) {
        if (byte <= 3 && escaped.at(-1) === 0 && escaped.at(-2) === 0) escaped.push(3);
        escaped.push(byte);
    }
    return Buffer.from([0, 0, 1, 33 << 1, 1, ...escaped]);
};
const slice = (type, temporalId) => Buffer.from([0, 0, 1, type << 1, temporalId + 1, 0xaa, 0xbb, 0xcc]);
const pes = (...nals) => Buffer.concat([Buffer.from('000001e000008000000000', 'hex').subarray(0, 9), ...nals]);

const run = async packets => {
    const transform = new UhdFrameDropTransform();
    const chunks = [];
    transform.on('data', chunk => chunks.push(chunk));
    const data = Buffer.concat(packets);
    for (let i = 0; i < data.length; i += 1000) transform.write(data.subarray(i, i + 1000));
    await new Promise(resolve => transform.end(resolve));
    await new Promise(resolve => setImmediate(resolve));
    const out = Buffer.concat(chunks);
    const video = [];
    for (let i = 0; i < out.length; i += 188) {
        const p = out.subarray(i, i + 188);
        if ((((p[1] & 0x1f) << 8) | p[2]) === VIDEO) video.push(p);
    }
    return { out, video };
};

const source = height => [
    pat,
    pmt,
    packet(VIDEO, true, 0, pes(sps((height / 9) * 16, height), slice(21, 0))),
    packet(VIDEO, true, 1, pes(slice(2, 3))), // 捨てる: 最上位階層の非参照
    packet(VIDEO, true, 2, pes(slice(1, 2))),
    packet(VIDEO, true, 3, pes(slice(8, 3))), // 捨てる
    packet(VIDEO, true, 4, pes(slice(0, 1))), // 下の階層の非参照は上の階層が参照しうる
];

test('8K は最上位階層の非参照ピクチャだけを落とし、continuity_counter を詰める', async () => {
    const { video } = await run(source(4320));
    assert.deepEqual(
        video.map(p => p[3] & 0x0f),
        [0, 1, 2],
    );
});

test('4K は何も落とさない', async () => {
    const input = source(2160);
    const { out } = await run(input);
    assert.deepEqual(out, Buffer.concat(input));
});

test('4K/8K の記号を読める表記へ置き換える', () => {
    assert.equal(StrUtil.replaceEnclosedCharacters('\u{1f19f}第九\u{1f1a2}\u{1f1a7}'), '[8K]第九[22.2][HDR]');
});

test('階層化されていない 8K は何も落とさない', async () => {
    const input = [
        pat,
        pmt,
        packet(VIDEO, true, 0, pes(sps(7680, 4320, 0), slice(21, 0))),
        packet(VIDEO, true, 1, pes(slice(0, 0))),
    ];
    const { out } = await run(input);
    assert.deepEqual(out, Buffer.concat(input));
});

test('最初のスライスより前に VPS または SPS がある PES は落とさない', async () => {
    const vps = Buffer.from([0, 0, 1, 32 << 1, 1, 0x80]);
    const inputs = [
        [pat, pmt, packet(VIDEO, true, 0, pes(sps(7680, 4320), slice(21, 0))),
            packet(VIDEO, true, 1, pes(vps, slice(2, 3))), packet(VIDEO, true, 2, pes(slice(1, 2)))],
        [pat, pmt, packet(VIDEO, true, 0, pes(sps(7680, 4320), slice(21, 0))),
            packet(VIDEO, true, 1, pes(sps(7680, 4320), slice(2, 3))), packet(VIDEO, true, 2, pes(slice(1, 2)))],
    ];
    for (const input of inputs) {
        const { out } = await run(input);
        assert.deepEqual(out, Buffer.concat(input));
    }
});

test('PPS だけが先行する PES は従来どおり落とす', async () => {
    const pps = Buffer.from([0, 0, 1, 34 << 1, 1, 0x80]);
    const input = [
        pat,
        pmt,
        packet(VIDEO, true, 0, pes(sps(7680, 4320), slice(21, 0))),
        packet(VIDEO, true, 1, pes(pps, slice(2, 3))),
        packet(VIDEO, true, 2, pes(slice(1, 2))),
    ];
    const { video } = await run(input);
    assert.equal(video.length, 2);
});

test('多数のパケットにまたがる大きなピクチャも丸ごと落とす', async () => {
    const input = [
        pat,
        pmt,
        packet(VIDEO, true, 0, pes(sps(7680, 4320), slice(21, 0))),
        packet(VIDEO, true, 1, pes(slice(2, 3))),
    ];
    for (let i = 2; i < 600; i++) input.push(packet(VIDEO, false, i & 0x0f, Buffer.alloc(184, 0x55)));
    input.push(packet(VIDEO, true, 600 & 0x0f, pes(slice(1, 2))));
    const { video } = await run(input);
    assert.equal(video.length, 2);
});
