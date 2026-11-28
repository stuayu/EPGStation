'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const path = require('node:path');
const test = require('node:test');

const clientRequire = createRequire(path.resolve(__dirname, '../../client/package.json'));
const ts = clientRequire('typescript');
const source = fs.readFileSync(path.resolve(__dirname, '../../client/src/platform/appDiagnosticsUtils.ts'), 'utf8');
const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const loaded = { exports: {} };
new Function('require', 'module', 'exports', outputText)(clientRequire, loaded, loaded.exports);
const {
    calcMbps,
    formatMbps,
    formatMegabytes,
    formatMaxFps,
    formatHardwareFlag,
    formatResolution,
    groupDecodersByMime,
    summarizeMpeg2Decoder,
    totalTrafficBytes,
    UNAVAILABLE_LABEL,
    MEASURING_LABEL,
} = loaded.exports;

/**
 * テスト用のデコーダを作る。既定値は「取得できた値」。
 * @param overrides: object 上書きする項目
 * @return object デコーダ
 */
function decoder(overrides) {
    return {
        mime: 'video/avc',
        name: 'c2.test',
        hardwareAccelerated: true,
        softwareOnly: false,
        estimated: false,
        maxWidth: 1920,
        maxHeight: 1080,
        maxFps: 60,
        profileLevels: [],
        ...overrides,
    };
}

test('通信量の合計は 3 区分の和で、どれか 1 つでも不正なら null (推測しない)', () => {
    assert.equal(totalTrafficBytes({ videoBytes: 100, audioBytes: 20, otherBytes: 3 }), 123);
    assert.equal(totalTrafficBytes({ videoBytes: 100, audioBytes: NaN, otherBytes: 3 }), null);
    assert.equal(totalTrafficBytes({ videoBytes: -1, audioBytes: 0, otherBytes: 0 }), null);
    assert.equal(totalTrafficBytes({ videoBytes: undefined, audioBytes: 0, otherBytes: 0 }), null);
});

test('バイト数は MB (1024*1024 単位) を小数 1 桁で表示し、不正値は取得不可', () => {
    assert.equal(formatMegabytes(0), '0.0 MB');
    assert.equal(formatMegabytes(1024 * 1024), '1.0 MB');
    assert.equal(formatMegabytes(1.5 * 1024 * 1024), '1.5 MB');
    assert.equal(formatMegabytes(null), UNAVAILABLE_LABEL);
    assert.equal(formatMegabytes(undefined), UNAVAILABLE_LABEL);
    assert.equal(formatMegabytes(-5), UNAVAILABLE_LABEL);
    assert.equal(formatMegabytes(Infinity), UNAVAILABLE_LABEL);
});

test('Mbps は前回との差 (バイト) を 8 倍して秒で割る (10^6 bit/s 単位)', () => {
    // 1 秒で 125000 バイト = 1,000,000 bit = 1 Mbps
    assert.equal(calcMbps({ totalBytes: 0, atMs: 0 }, { totalBytes: 125000, atMs: 1000 }), 1);
    // 2 秒で 250000 バイトなら、速度は 1 Mbps のまま
    assert.equal(calcMbps({ totalBytes: 1000, atMs: 5000 }, { totalBytes: 251000, atMs: 7000 }), 1);
});

test('前回が無い・時刻が進んでいない・累計が減った場合は null (計測中として扱う)', () => {
    assert.equal(calcMbps(null, { totalBytes: 100, atMs: 1000 }), null);
    assert.equal(calcMbps({ totalBytes: 0, atMs: 1000 }, { totalBytes: 100, atMs: 1000 }), null);
    assert.equal(calcMbps({ totalBytes: 0, atMs: 2000 }, { totalBytes: 100, atMs: 1000 }), null);
    // ネイティブ側の再起動などで累計が巻き戻ったときは速度を出さない
    assert.equal(calcMbps({ totalBytes: 500, atMs: 0 }, { totalBytes: 100, atMs: 1000 }), null);
});

test('Mbps の表示: null は計測中、数値は小数 2 桁', () => {
    assert.equal(formatMbps(null), MEASURING_LABEL);
    assert.equal(formatMbps(NaN), MEASURING_LABEL);
    assert.equal(formatMbps(0), '0.00 Mbps');
    assert.equal(formatMbps(12.345), '12.35 Mbps');
});

test('MPEG-2 のハードウェアデコーダがあれば success、推定なら「（推定）」を付ける', () => {
    const measured = summarizeMpeg2Decoder([decoder({ mime: 'video/mpeg2', hardwareAccelerated: true })]);
    assert.equal(measured.status, 'hardware');
    assert.equal(measured.tone, 'success');
    assert.equal(measured.label, 'ハードウェアデコーダあり');

    const estimated = summarizeMpeg2Decoder([decoder({ mime: 'video/mpeg2', hardwareAccelerated: true, estimated: true })]);
    assert.equal(estimated.label, 'ハードウェアデコーダあり（推定）');
});

test('MPEG-2 の一覧が全部ソフトウェアなら software、MPEG-2 が無ければ absent', () => {
    const software = summarizeMpeg2Decoder([decoder({ mime: 'video/mpeg2', hardwareAccelerated: false })]);
    assert.equal(software.status, 'software');
    assert.equal(software.tone, 'warning');

    // H.264 だけの一覧では MPEG-2 のデコーダは見つからない
    const absent = summarizeMpeg2Decoder([decoder({ mime: 'video/avc' })]);
    assert.equal(absent.status, 'absent');
    assert.equal(absent.label, 'MPEG-2 のデコーダは見つかりません');
});

test('MPEG-2 の HW 区分が null なら推測せず取得不可、一覧そのものが無ければ取得できません', () => {
    const unknown = summarizeMpeg2Decoder([decoder({ mime: 'video/mpeg2', hardwareAccelerated: null })]);
    assert.equal(unknown.status, 'unknown');
    assert.equal(unknown.label, UNAVAILABLE_LABEL);

    const unavailable = summarizeMpeg2Decoder(null);
    assert.equal(unavailable.status, 'unavailable');
    assert.equal(unavailable.label, 'デコーダ情報を取得できません');
});

test('MPEG-2 の判定は video/mpeg2 の大文字小文字と空白を区別しない', () => {
    const summary = summarizeMpeg2Decoder([decoder({ mime: ' Video/MPEG2 ', hardwareAccelerated: true })]);
    assert.equal(summary.status, 'hardware');
});

test('ハードウェア区分の表示: null は取得不可、推定は「（推定）」を付ける', () => {
    assert.equal(formatHardwareFlag(decoder({ hardwareAccelerated: null })), UNAVAILABLE_LABEL);
    assert.equal(formatHardwareFlag(decoder({ hardwareAccelerated: true })), 'ハードウェア');
    assert.equal(formatHardwareFlag(decoder({ hardwareAccelerated: false })), 'ソフトウェア');
    assert.equal(formatHardwareFlag(decoder({ hardwareAccelerated: false, estimated: true })), 'ソフトウェア（推定）');
});

test('最大解像度と fps の表示: 欠けた値は取得不可', () => {
    assert.equal(formatResolution(3840, 2160), '3840×2160');
    assert.equal(formatResolution(null, 2160), UNAVAILABLE_LABEL);
    assert.equal(formatResolution(1920, null), UNAVAILABLE_LABEL);
    assert.equal(formatMaxFps(59.94), '59.94 fps');
    assert.equal(formatMaxFps(null), UNAVAILABLE_LABEL);
});

test('デコーダは MIME ごとにまとめ、出現順を保つ', () => {
    const groups = groupDecodersByMime([
        decoder({ mime: 'video/avc', name: 'a' }),
        decoder({ mime: 'video/hevc', name: 'b' }),
        decoder({ mime: 'video/avc', name: 'c' }),
    ]);
    assert.deepEqual(
        groups.map(group => [group.mime, group.items.map(item => item.name)]),
        [
            ['video/avc', ['a', 'c']],
            ['video/hevc', ['b']],
        ],
    );
    assert.deepEqual(groupDecodersByMime([]), []);
});
