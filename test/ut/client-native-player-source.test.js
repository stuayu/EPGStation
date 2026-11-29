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
const { decideNativeSource, hasMpeg2HardwareDecoder, countHlsSegments, formatNativeStatsLine, isIosDirectPlayableRecorded, IOS_RECORDED_FILE_PLUGIN_SUPPORTED } = loaded.exports;

/** 同じ TS を IOS_RECORDED_FILE_PLUGIN_SUPPORTED だけ true にして読み直す (プラグインが元ファイルを扱える前提の配線を検証する) */
function loadWithIosPluginSupported() {
    const patched = source.replace('export const IOS_RECORDED_FILE_PLUGIN_SUPPORTED = false;', 'export const IOS_RECORDED_FILE_PLUGIN_SUPPORTED = true;');
    assert.notEqual(patched, source, '置換対象が見つからない (定数の定義が変わった)');
    const out = ts.transpileModule(patched, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    const mod = { exports: {} };
    new Function('require', 'module', 'exports', out)(clientRequire, mod, mod.exports);

    return mod.exports;
}


const base = { os: 'android', hasMpeg2Hw: false, channelId: 12, mode: 0, noDecoderSeen: false };

const recordedBase = { kind: 'recorded', os: 'android', videoFileId: 42, mode: 3, noDecoderSeen: false };
const hlsDecision = { kind: 'recorded-hls', videoFileId: 42, mode: 3 };

test('録画 Android: 対象コーデックの HW デコーダがあれば元ファイル (直接再生が最優先)', () => {
    for (const [codec, mime] of [['mpeg2video', 'video/mpeg2'], ['h264', 'video/avc'], ['hevc', 'video/hevc']]) {
        const decoder = { mime, hardwareAccelerated: true };
        assert.deepEqual(decideNativeSource({ ...recordedBase, videoCodec: codec, decoders: [decoder] }), { kind: 'recorded-file', path: '/api/videos/42' });
    }
});

test('録画 Android: HW デコーダが無い (HW 不明・software のみ) ときは変換 HLS へ落とす', () => {
    const decoder = { mime: 'video/hevc', hardwareAccelerated: false };
    assert.deepEqual(decideNativeSource({ ...recordedBase, videoCodec: 'hevc', decoders: [decoder] }), hlsDecision);
    assert.deepEqual(decideNativeSource({ ...recordedBase, videoCodec: 'hevc', decoders: null }), hlsDecision);
});

test('録画 Android: コーデック不明・未対応コーデックは変換 HLS へ落とす', () => {
    assert.deepEqual(decideNativeSource({ ...recordedBase, videoCodec: null, decoders: null }), hlsDecision);
    assert.deepEqual(decideNativeSource({ ...recordedBase, videoCodec: 'vp9', decoders: [{ mime: 'video/x-vnd.on2.vp9', hardwareAccelerated: true }] }), hlsDecision);
});

test('録画 Android: NO_DECODER を受けた元ファイルは繰り返さず変換 HLS へ回す (元ファイルを再度読まない)', () => {
    const decoder = { mime: 'video/avc', hardwareAccelerated: true };
    assert.deepEqual(decideNativeSource({ ...recordedBase, videoCodec: 'h264', decoders: [decoder], noDecoderSeen: true }), hlsDecision);
});

test('録画: 変換 HLS が使えない (hlsAvailable=false) と直接再生もできないときは理由付きの unsupported', () => {
    const noHw = decideNativeSource({ ...recordedBase, videoCodec: 'hevc', decoders: null, hlsAvailable: false });
    assert.equal(noHw.kind, 'unsupported');
    assert.match(noHw.reason, /ハードウェアデコーダがなく/);
    const noDecoder = decideNativeSource({ ...recordedBase, videoCodec: 'h264', decoders: [{ mime: 'video/avc', hardwareAccelerated: true }], noDecoderSeen: true, hlsAvailable: false });
    assert.equal(noDecoder.kind, 'unsupported');
    assert.match(noDecoder.reason, /映像を再生できず/);
    // 直接再生できるなら hlsAvailable=false でも元ファイルを使う
    assert.deepEqual(decideNativeSource({ ...recordedBase, videoCodec: 'h264', decoders: [{ mime: 'video/avc', hardwareAccelerated: true }], hlsAvailable: false }), { kind: 'recorded-file', path: '/api/videos/42' });
});

test('録画: 不正な videoFileId / mode は直接でも変換でも unsupported (推測で URL を作らない)', () => {
    assert.equal(decideNativeSource({ ...recordedBase, videoFileId: 0, videoCodec: 'h264', decoders: [{ mime: 'video/avc', hardwareAccelerated: true }] }).kind, 'unsupported');
    assert.equal(decideNativeSource({ ...recordedBase, videoFileId: 1.5, os: 'ios' }).kind, 'unsupported');
    assert.equal(decideNativeSource({ ...recordedBase, mode: -1, os: 'ios' }).kind, 'unsupported');
    assert.equal(decideNativeSource({ ...recordedBase, mode: NaN, videoCodec: null, decoders: null }).kind, 'unsupported');
});

test('録画: Web (ブラウザ) は再生方式を決めない', () => {
    assert.equal(decideNativeSource({ ...recordedBase, os: 'web' }).kind, 'unsupported');
});

test('録画 iOS: 既定 (プラグインが元ファイル未対応) では MP4 / TS / MPEG-2 / 不明をすべて変換 HLS にする', () => {
    assert.equal(IOS_RECORDED_FILE_PLUGIN_SUPPORTED, false);
    const iosBase = { ...recordedBase, os: 'ios', decoders: null };
    const mp4 = { container: 'mov,mp4,m4a,3gp,3g2,mj2', videoCodec: 'h264', audioCodec: 'aac' };
    assert.deepEqual(decideNativeSource({ ...iosBase, ...mp4 }), hlsDecision);
    assert.deepEqual(decideNativeSource({ ...iosBase, container: 'mpegts', videoCodec: 'h264', audioCodec: 'aac' }), hlsDecision);
    assert.deepEqual(decideNativeSource({ ...iosBase, container: 'mpegts', videoCodec: 'mpeg2video', audioCodec: 'aac' }), hlsDecision);
    assert.deepEqual(decideNativeSource({ ...iosBase }), hlsDecision);
    assert.deepEqual(decideNativeSource({ ...iosBase, container: 'mp4', videoCodec: null, audioCodec: null }), hlsDecision);
});

test('録画 iOS: 変換 HLS が無ければ unsupported (理由付き)', () => {
    const decision = decideNativeSource({ ...recordedBase, os: 'ios', hlsAvailable: false });
    assert.equal(decision.kind, 'unsupported');
    assert.match(decision.reason, /変換 HLS/);
});

test('録画 iOS: プラグインが元ファイルを扱えると仮定したとき、直接再生の条件を満たす MP4 だけ元ファイルにする', () => {
    const plugin = loadWithIosPluginSupported();
    const iosBase = { ...recordedBase, os: 'ios', decoders: null };
    const direct = plugin.decideNativeSource({ ...iosBase, container: 'mov,mp4,m4a,3gp,3g2,mj2', videoCodec: 'hevc', audioCodec: 'aac' });
    assert.deepEqual(direct, { kind: 'recorded-file', path: '/api/videos/42' });
    assert.deepEqual(plugin.decideNativeSource({ ...iosBase, container: 'mpegts', videoCodec: 'h264', audioCodec: 'aac' }), hlsDecision);
    assert.deepEqual(plugin.decideNativeSource({ ...iosBase, container: 'mp4', videoCodec: 'h264', audioCodec: 'ac3' }), hlsDecision);
    assert.deepEqual(plugin.decideNativeSource({ ...iosBase, container: 'mp4', videoCodec: null, audioCodec: 'aac' }), hlsDecision);
});

test('iOS の直接再生判定: MP4 / MOV 系 + H.264 or HEVC + AAC だけ ok', () => {
    const ok = { container: 'mov,mp4,m4a,3gp,3g2,mj2', videoCodec: 'h264', audioCodec: 'aac' };
    assert.equal(isIosDirectPlayableRecorded(ok).ok, true);
    assert.equal(isIosDirectPlayableRecorded({ ...ok, container: 'mp4', videoCodec: 'HEVC' }).ok, true);
    assert.equal(isIosDirectPlayableRecorded({ ...ok, container: 'mov' }).ok, true);
    assert.equal(isIosDirectPlayableRecorded({ ...ok, container: 'm4v' }).ok, true);
    assert.equal(isIosDirectPlayableRecorded({ ...ok, container: null }).ok, false);
    assert.equal(isIosDirectPlayableRecorded({ ...ok, container: 'mpegts' }).ok, false);
    assert.equal(isIosDirectPlayableRecorded({ ...ok, container: 'matroska,webm' }).ok, false);
    assert.equal(isIosDirectPlayableRecorded({ ...ok, videoCodec: 'mpeg2video' }).ok, false);
    assert.equal(isIosDirectPlayableRecorded({ ...ok, videoCodec: null }).ok, false);
    assert.equal(isIosDirectPlayableRecorded({ ...ok, audioCodec: 'ac3' }).ok, false);
    assert.equal(isIosDirectPlayableRecorded({ ...ok, audioCodec: null }).ok, false);
    assert.equal(isIosDirectPlayableRecorded({ ...ok, audioCodec: null }).reason, '音声コーデックが AAC ではありません');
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
