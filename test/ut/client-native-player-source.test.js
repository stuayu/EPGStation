'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const path = require('node:path');
const test = require('node:test');

const clientRequire = createRequire(path.resolve(__dirname, '../../client/package.json'));
const ts = clientRequire('typescript');
const source = fs.readFileSync(path.resolve(__dirname, '../../client/src/platform/nativePlayerSourceUtils.ts'), 'utf8');
const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const loaded = { exports: {} };
new Function('require', 'module', 'exports', outputText)(clientRequire, loaded, loaded.exports);
const { decideNativeSource, hasMpeg2HardwareDecoder, countHlsSegments, formatNativeStatsLine } = loaded.exports;

const base = { os: 'android', hasMpeg2Hw: false, channelId: 12, mode: 0, noDecoderSeen: false };

test('録画は Android で対象コーデックの HW デコーダがある場合だけ元ファイルを使う', () => {
    const recorded = { kind: 'recorded', os: 'android', videoFileId: 42, mode: 0, noDecoderSeen: false };
    for (const [codec, mime] of [['mpeg2video', 'video/mpeg2'], ['h264', 'video/avc'], ['hevc', 'video/hevc']]) {
        const decoder = { mime, hardwareAccelerated: true };
        assert.deepEqual(decideNativeSource({ ...recorded, videoCodec: codec, decoders: [decoder] }), { kind: 'recorded-file', path: '/api/videos/42' });
        assert.equal(decideNativeSource({ ...recorded, videoCodec: codec, decoders: [{ ...decoder, hardwareAccelerated: false }] }).kind, 'unsupported');
        assert.equal(decideNativeSource({ ...recorded, videoCodec: codec, decoders: [decoder], noDecoderSeen: true }).kind, 'unsupported');
    }
    assert.equal(decideNativeSource({ ...recorded, videoCodec: null, decoders: null }).kind, 'unsupported');
    assert.equal(decideNativeSource({ ...recorded, videoCodec: 'vp9', decoders: [{ mime: 'video/x-vnd.on2.vp9', hardwareAccelerated: true }] }).kind, 'unsupported');
    assert.equal(decideNativeSource({ ...recorded, videoFileId: 0, videoCodec: 'h264', decoders: [] }).kind, 'unsupported');
});

test('録画は iOS ではコーデックに関係なく HLS を使う', () => {
    const input = { kind: 'recorded', os: 'ios', videoFileId: 42, mode: 3, videoCodec: null, decoders: null, noDecoderSeen: false };
    assert.deepEqual(decideNativeSource(input), { kind: 'recorded-hls', videoFileId: 42, mode: 3 });
    assert.equal(decideNativeSource({ ...input, mode: -1 }).kind, 'unsupported');
    assert.equal(decideNativeSource({ ...input, os: 'web' }).kind, 'unsupported');
});

test('iOS は HLS 固定 (MPEG-2 の有無に関係なく)', () => {
    assert.deepEqual(decideNativeSource({ ...base, os: 'ios' }), { kind: 'hls', channelId: 12, mode: 0 });
    assert.deepEqual(decideNativeSource({ ...base, os: 'ios', hasMpeg2Hw: true, mode: 3 }), { kind: 'hls', channelId: 12, mode: 3 });
});

test('Android は MPEG-2 HW デコーダがあれば original (mode は付けない)', () => {
    assert.deepEqual(decideNativeSource({ ...base, hasMpeg2Hw: true }), { kind: 'ts', container: 'original', path: '/api/streams/live/12/original' });
});

test('Android で MPEG-2 HW が無ければ m2tsll (mode 付き)', () => {
    assert.deepEqual(decideNativeSource({ ...base, mode: 4 }), { kind: 'ts', container: 'm2tsll', path: '/api/streams/live/12/m2tsll?mode=4' });
});

test('original で NO_DECODER を受けたあとは m2tsll へ切り替える', () => {
    assert.deepEqual(decideNativeSource({ ...base, hasMpeg2Hw: true, noDecoderSeen: true }), {
        kind: 'ts',
        container: 'm2tsll',
        path: '/api/streams/live/12/m2tsll?mode=0',
    });
});

test('Web (ブラウザ) は再生方式を決めない', () => {
    assert.equal(decideNativeSource({ ...base, os: 'web' }).kind, 'unsupported');
});

test('不正な channelId / mode は unsupported (推測で配信先を作らない)', () => {
    assert.equal(decideNativeSource({ ...base, channelId: 0 }).kind, 'unsupported');
    assert.equal(decideNativeSource({ ...base, channelId: 1.5 }).kind, 'unsupported');
    assert.equal(decideNativeSource({ ...base, mode: -1 }).kind, 'unsupported');
    assert.equal(decideNativeSource({ ...base, os: 'ios', mode: NaN }).kind, 'unsupported');
});

test('デコーダ一覧: MPEG-2 かつ hardwareAccelerated=true だけを HW とみなす', () => {
    const decoder = (mime, hardwareAccelerated) => ({ mime, name: 'x', hardwareAccelerated, softwareOnly: null, estimated: false, maxWidth: null, maxHeight: null, maxFps: null, profileLevels: [] });
    assert.equal(hasMpeg2HardwareDecoder(null), false);
    assert.equal(hasMpeg2HardwareDecoder([]), false);
    assert.equal(hasMpeg2HardwareDecoder([decoder('video/mpeg2', false), decoder('video/avc', true)]), false);
    assert.equal(hasMpeg2HardwareDecoder([decoder('video/mpeg2', null)]), false);
    assert.equal(hasMpeg2HardwareDecoder([decoder('video/mpeg2', true)]), true);
    assert.equal(hasMpeg2HardwareDecoder([decoder(' Video/MPEG2 ', true)]), true);
});

test('変種プレイリストの #EXTINF を数える (LF / CRLF 両対応)', () => {
    assert.equal(countHlsSegments('#EXTM3U\n#EXTINF:1.0,\na.ts\n'), 1);
    assert.equal(countHlsSegments('#EXTM3U\r\n#EXTINF:1.0,\r\na.ts\r\n#EXTINF:1.0,\r\nb.ts\r\n'), 2);
    assert.equal(countHlsSegments('#EXTM3U\n#EXT-X-VERSION:3\n'), 0);
});

test('統計の 1 行: 取れない値は「取得不可」にし、推測値を入れない', () => {
    assert.equal(formatNativeStatsLine({ decoderName: 'c2.decoder', width: 1920, height: 1080 }), 'デコーダ: c2.decoder / 解像度: 1920x1080');
    assert.equal(formatNativeStatsLine({ decoderName: null, width: null, height: null }), 'デコーダ: 取得不可 / 解像度: 取得不可');
    assert.equal(formatNativeStatsLine({ decoderName: '', width: 720, height: null }), 'デコーダ: 取得不可 / 解像度: 取得不可');
    assert.equal(formatNativeStatsLine({ decoderName: 'x', width: 0, height: 0 }), 'デコーダ: x / 解像度: 取得不可');
});
