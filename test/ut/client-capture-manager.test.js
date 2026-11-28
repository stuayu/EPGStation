'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const test = require('node:test');
const clientRequire = createRequire(path.resolve(__dirname, '../../client/package.json'));
const ts = clientRequire('typescript');
const CLIENT_SRC = path.resolve(__dirname, '../../client/src');

// client/src の TypeScript を相対 import と `@/` の解決つきで読み込む (Vue や DOM には依存させない)
const cache = new Map();
function loadTs(file) {
    const abs = path.resolve(file);
    if (cache.has(abs)) return cache.get(abs).exports;
    const source = fs.readFileSync(abs, 'utf8');
    const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
    const mod = { exports: {} };
    cache.set(abs, mod);
    const resolveModule = id => {
        const base = id.startsWith('@/') ? path.join(CLIENT_SRC, id.slice(2)) : path.resolve(path.dirname(abs), id);
        for (const candidate of [`${base}.ts`, path.join(base, 'index.ts')]) {
            if (fs.existsSync(candidate)) return candidate;
        }
        throw new Error(`cannot resolve ${id} from ${abs}`);
    };
    const req = id => (id.startsWith('.') || id.startsWith('@/') ? loadTs(resolveModule(id)) : clientRequire(id));
    new Function('require', 'module', 'exports', outputText)(req, mod, mod.exports);
    return mod.exports;
}

const M = loadTs(path.resolve(__dirname, '../../client/src/util/capture/CaptureManager.ts'));
const { readCaptureExif, insertCaptureExif } = loadTs(path.resolve(__dirname, '../../src/util/CaptureExifUtil.ts'));

// 最小の JPEG (SOI + 任意のセグメント + EOI) を n バイトで作る
function jpegOfSize(n) {
    const bytes = new Uint8Array(n);
    const payload = n - 8;
    bytes.set([0xff, 0xd8, 0xff, 0xe0, (payload + 2) >>> 8, (payload + 2) & 0xff], 0);
    bytes[n - 2] = 0xff;
    bytes[n - 1] = 0xd9;
    return bytes;
}

// SOF0 を持つ JPEG (画素数を読めることを確認する用)
function jpegWithSof(width, height) {
    const sof = [0xff, 0xc0, 0x00, 0x11, 0x08, height >>> 8, height & 0xff, width >>> 8, width & 0xff, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01];
    return Uint8Array.from([0xff, 0xd8, ...sof, 0xff, 0xd9]);
}

// 描画命令を記録する canvas。failDraw を持つ source は描画で例外にし、exportFailsWithLayers は重ねた後の書き出しを失敗させる
function makeEnv({ exportFailsWithLayers = false } = {}) {
    const canvases = [];
    const createCanvas = (width, height) => {
        const canvas = {
            width,
            height,
            drawn: [],
            getContext: () => ({
                font: '',
                textBaseline: '',
                lineJoin: '',
                lineWidth: 0,
                strokeStyle: '',
                fillStyle: '',
                drawImage: source => {
                    if (source && source.failDraw === true) throw new Error('draw failed');
                    canvas.drawn.push(source && source.name ? source.name : 'frame');
                },
                strokeText: () => undefined,
                fillText: () => undefined,
            }),
            toBlob: (callback, type, quality) => {
                if (exportFailsWithLayers && canvas.drawn.length > 1) throw new Error('SecurityError');
                const size = type === 'image/png' ? 40 : Math.round((quality ?? 1) * 4000);
                const bytes = type === 'image/png' ? new Uint8Array(size).fill(0x89) : jpegOfSize(size);
                callback(new Blob([bytes], { type }));
            },
        };
        canvases.push(canvas);
        return canvas;
    };
    return {
        canvases,
        createCanvas,
        decodeBlob: async blob => {
            const bytes = new Uint8Array(await blob.arrayBuffer());
            const size = M.readJpegSize(bytes) ?? { width: 4, height: 4 };
            return { name: 'decoded', width: size.width, height: size.height, close() { this.closed = true; } };
        },
    };
}

// 描画失敗・書き出し失敗を意図的に起こすテストでは、警告ログを抑制して出力を読みやすく保つ
async function quietWarn(fn) {
    const warn = console.warn;
    console.warn = () => undefined;
    try {
        return await fn();
    } finally {
        console.warn = warn;
    }
}

const CHANNEL_ID = 32736 * 100000 + 1024;
const START = Date.parse('2026-11-28T12:00:00Z');

function liveProgram(overrides = {}) {
    return M.buildCaptureProgramSnapshot({
        channelId: CHANNEL_ID,
        eventId: 123,
        title: '番組名',
        description: '概要',
        startAt: START,
        endAt: START + 30 * 60 * 1000,
        ...overrides,
    });
}

function liveSnapshot(overrides = {}) {
    return M.createCaptureSnapshot({
        source: 'live',
        capturedAtMs: START + 5 * 60 * 1000,
        playbackPositionSec: null,
        program: liveProgram(),
        channelName: '放送局',
        ...overrides,
    });
}

const jpegFrame = () => ({ name: 'frame', width: 1920, height: 1080 });

async function readExif(blob) {
    return readCaptureExif(new Uint8Array(await blob.arrayBuffer()));
}

test('番組 ID から networkId / serviceId / eventId を分解する', () => {
    const program = liveProgram();
    assert.equal(program.networkId, 32736);
    assert.equal(program.serviceId, 1024);
    assert.equal(program.eventId, 123);
    // programId = channelId * 100000 + eventId の関係が成り立つこと
    assert.equal((CHANNEL_ID * 100000 + 123) % 100000, 123);
    assert.equal(liveProgram({ eventId: null }).eventId, -1);
    assert.equal(liveProgram({ description: null }).description, '');
});

test('ライブ: 実際に描けたレイヤーだけを合成フラグに立て、EXIF にも同じ値を書く', async () => {
    await quietWarn(async () => {
        const env = makeEnv();
        const result = await new M.CaptureManager(env).capture({
            frame: jpegFrame(),
            layers: [
                { kind: 'caption', source: { name: 'caption' } },
                { kind: 'superimpose', source: { name: 'superimpose', failDraw: true } },
                { kind: 'comment', source: null },
            ],
            snapshot: liveSnapshot(),
            output: { format: 'jpeg', embedMetadata: true, software: 'EPGStation v2.15.0' },
        });

        assert.deepEqual(result.composited, { caption: true, superimpose: false, comment: false });
        assert.deepEqual(result.failedLayers, ['superimpose', 'comment']);
        assert.equal(result.embedded, true);
        const exif = await readExif(result.blob);
        assert.equal(exif.konomi.is_caption_composited, true);
        assert.equal(exif.konomi.is_comment_composited, false);
        assert.equal(exif.epgs.is_superimpose_composited, false);
        assert.equal(exif.epgs.source_type, 'live');
        assert.equal(exif.epgs.channel_name, '放送局');
        assert.equal(exif.software, 'EPGStation v2.15.0');
    });
});

test('要求後に入力を書き換えても、固定したスナップショットの値で書く', async () => {
    const program = { networkId: 1, serviceId: 2, eventId: 3, title: '元の番組', description: '', startAt: START, endAt: START + 60000 };
    const snapshot = M.createCaptureSnapshot({ source: 'live', capturedAtMs: START, playbackPositionSec: null, program, channelName: '元の局' });
    program.title = '別の番組';
    program.startAt = START + 99999999;

    const result = await new M.CaptureManager(makeEnv()).capture({
        frame: jpegFrame(),
        layers: [],
        snapshot,
        output: { format: 'jpeg', embedMetadata: true, software: null },
    });

    assert.equal(Object.isFrozen(snapshot), true);
    const exif = await readExif(result.blob);
    assert.equal(exif.konomi.title, '元の番組');
    // START は UTC 12:00 = JST 21:00
    assert.equal(exif.konomi.start_time, '2026-11-28T21:00:00+09:00');
    assert.equal(exif.konomi.network_id, 1);
    assert.equal(exif.epgs.channel_name, '元の局');
});

test('番組が取れないときは仕様の sentinel で書く', () => {
    const snapshot = M.createCaptureSnapshot({ source: 'live', capturedAtMs: null, playbackPositionSec: null, program: null, channelName: null });
    const bundle = M.buildCaptureMetadataBundle(snapshot, { caption: true, superimpose: false, comment: false });

    assert.equal(bundle.konomi.network_id, -1);
    assert.equal(bundle.konomi.service_id, -1);
    assert.equal(bundle.konomi.event_id, -1);
    assert.equal(bundle.konomi.title, '放送休止');
    assert.equal(bundle.konomi.description, '');
    assert.equal(bundle.konomi.start_time, '2000-01-01T00:00:00+09:00');
    assert.equal(bundle.konomi.captured_at, '2000-01-01T00:00:00+09:00');
    assert.equal(bundle.konomi.duration, 0);
    assert.equal(bundle.konomi.is_caption_composited, true);
    assert.equal(bundle.epgs.channel_name, null);
});

test('録画: 再生位置を書き、録画開始時刻が無ければ撮影時刻は sentinel にする', () => {
    const recorded = M.createCaptureSnapshot({
        source: 'recorded',
        capturedAtMs: M.resolveRecordedCaptureTime(null, 300.5),
        playbackPositionSec: 300.5,
        program: liveProgram(),
        channelName: null,
    });
    const bundle = M.buildCaptureMetadataBundle(recorded, { caption: false, superimpose: false, comment: false });

    assert.equal(bundle.konomi.captured_playback_position, 300.5);
    assert.equal(bundle.konomi.captured_at, '2000-01-01T00:00:00+09:00');
    assert.equal(bundle.epgs.source_type, 'recorded');
    assert.equal(bundle.konomi.duration, 1800);
});

test('録画: 録画開始 + 再生位置を撮影時刻にし、再生位置が無ければ null', () => {
    assert.equal(M.resolveRecordedCaptureTime(START, 10.5), START + 10500);
    assert.equal(M.resolveRecordedCaptureTime(null, 10), null);
    assert.equal(M.resolveRecordedCaptureTime(START, null), null);
    assert.equal(M.createCaptureSnapshot({ source: 'recorded', capturedAtMs: START, playbackPositionSec: -1, program: null, channelName: null }).playbackPositionSec, null);
});

test('書き出しが字幕・弾幕込みで失敗したら映像のみで撮り直し、合成フラグを立てない', async () => {
    await quietWarn(async () => {
        const result = await new M.CaptureManager(makeEnv({ exportFailsWithLayers: true })).capture({
            frame: jpegFrame(),
            layers: [{ kind: 'caption', source: { name: 'caption' } }],
            snapshot: liveSnapshot(),
            output: { format: 'jpeg', embedMetadata: true, software: null },
        });

        assert.deepEqual(result.composited, { caption: false, superimpose: false, comment: false });
        assert.deepEqual(result.failedLayers, ['caption']);
        const exif = await readExif(result.blob);
        assert.equal(exif.konomi.is_caption_composited, false);
    });
});

test('メタデータなし出力は EXIF を入れない', async () => {
    const result = await new M.CaptureManager(makeEnv()).capture({
        frame: jpegFrame(),
        layers: [],
        snapshot: liveSnapshot(),
        output: { format: 'jpeg', embedMetadata: false, software: null },
    });

    assert.equal(result.embedded, false);
    const exif = await readExif(result.blob);
    assert.equal(exif.konomi, null);
    assert.equal(exif.epgs, null);
});

test('PNG 出力には EXIF を入れず、クリップボード用の PNG も EXIF なしで返す', async () => {
    const result = await new M.CaptureManager(makeEnv()).capture({
        frame: jpegFrame(),
        layers: [],
        snapshot: liveSnapshot(),
        output: { format: 'png', embedMetadata: true, software: null },
    });

    assert.equal(result.mimeType, 'image/png');
    assert.equal(result.embedded, false);
    assert.equal(result.blob.type, 'image/png');
    const png = await result.toPngBlob();
    assert.equal(png.type, 'image/png');
    assert.equal((await readExif(png)).konomi, null);
});

test('JPEG 入力で重ねるものが無ければ Canvas を使わず、EXIF だけを挿入する (二重圧縮しない)', async () => {
    const env = makeEnv();
    const source = jpegWithSof(1920, 1080);
    const result = await new M.CaptureManager(env).capture({
        frame: new Blob([source], { type: 'image/jpeg' }),
        layers: [],
        snapshot: liveSnapshot(),
        output: { format: 'jpeg', embedMetadata: true, software: null },
    });

    assert.equal(env.canvases.length, 0);
    assert.equal(result.width, 1920);
    assert.equal(result.height, 1080);
    const bytes = new Uint8Array(await result.blob.arrayBuffer());
    assert.equal(M.readJpegSize(bytes).width, 1920);
    assert.equal((await readExif(result.blob)).konomi.is_caption_composited, false);
});

test('JPEG 入力でもレイヤーがあれば Canvas で描き直す', async () => {
    const env = makeEnv();
    await new M.CaptureManager(env).capture({
        frame: new Blob([jpegWithSof(1920, 1080)], { type: 'image/jpeg' }),
        layers: [{ kind: 'comment', source: { name: 'comment' } }],
        snapshot: liveSnapshot(),
        output: { format: 'jpeg', embedMetadata: true, software: null },
    });

    assert.equal(env.canvases.length > 0, true);
});

test('入力の種類・重ねるものの有無・出力形式から再圧縮の要否を決める', () => {
    assert.equal(M.planCaptureEncoding({ isJpegFrame: true, hasOverlay: false, format: 'jpeg' }), 'reuse-jpeg');
    assert.equal(M.planCaptureEncoding({ isJpegFrame: true, hasOverlay: true, format: 'jpeg' }), 'reencode');
    assert.equal(M.planCaptureEncoding({ isJpegFrame: false, hasOverlay: false, format: 'jpeg' }), 'reencode');
    assert.equal(M.planCaptureEncoding({ isJpegFrame: true, hasOverlay: false, format: 'png' }), 'reencode');
});

test('要求するレイヤーは表示中のものだけで、モードに従って並ぶ', () => {
    const all = { caption: true, superimpose: true, comment: true };
    assert.deepEqual(M.planCaptureLayers('video', all), []);
    assert.deepEqual(M.planCaptureLayers('caption', all), ['caption', 'superimpose']);
    assert.deepEqual(M.planCaptureLayers('caption-comment', all), ['caption', 'superimpose', 'comment']);
    assert.deepEqual(M.planCaptureLayers('caption-comment', { caption: false, superimpose: false, comment: false }), []);
    assert.deepEqual(M.planCaptureLayers('caption', { caption: true, superimpose: false, comment: true }), ['caption']);
});

test('EXIF の Software は実際のバージョン、取れなければ製品名だけ', () => {
    assert.equal(M.formatCaptureSoftware('2.15.0-stuayu-260809'), 'EPGStation v2.15.0-stuayu-260809');
    assert.equal(M.formatCaptureSoftware(null), 'EPGStation');
    assert.equal(M.formatCaptureSoftware('  '), 'EPGStation');
});

test('JPEG の画素数を SOF から読む', () => {
    assert.deepEqual(M.readJpegSize(jpegWithSof(1920, 1080)), { width: 1920, height: 1080 });
    assert.equal(M.readJpegSize(Uint8Array.from([0x89, 0x50, 0x4e, 0x47])), null);
});

test('データ URL とバイト列を往復する (大きな配列でも壊れない)', () => {
    const bytes = new Uint8Array(70000);
    for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 31) & 0xff;
    const dataUrl = M.bytesToDataUrl(bytes, 'image/jpeg');
    assert.equal(dataUrl.startsWith('data:image/jpeg;base64,'), true);
    assert.deepEqual(M.dataUrlToBytes(dataUrl), bytes);
    assert.throws(() => M.dataUrlToBytes('not a data url'));
});

test('EXIF の撮影日時 (JST) を解釈する', () => {
    assert.equal(M.parseExifDateTime('2026:11:28 21:34:56'), Date.parse('2026-11-28T21:34:56+09:00'));
    assert.equal(M.parseExifDateTime('2026/11/28'), null);
    assert.equal(M.parseExifDateTime(null), null);
});

test('上限内の画像は EXIF を含めてそのまま返す (再エンコードしない)', async () => {
    const dataUrl = M.bytesToDataUrl(jpegOfSize(2000), 'image/jpeg');
    assert.equal(await M.fitCaptureDataUrl(dataUrl, 5000, makeEnv()), dataUrl);
});

test('上限を超える画像は EXIF を保ったまま縮小する', async () => {
    const env = makeEnv();
    const withExif = insertCaptureExif(jpegOfSize(5000), {
        konomi: M.buildCaptureMetadataBundle(liveSnapshot(), { caption: true, superimpose: false, comment: false }).konomi,
        epgs: null,
        software: 'EPGStation v2.15.0',
        capturedAt: new Date(START),
    });
    const fitted = await M.fitCaptureDataUrl(M.bytesToDataUrl(withExif, 'image/jpeg'), 4000, env);

    const bytes = M.dataUrlToBytes(fitted);
    assert.equal(bytes.length <= 4000, true);
    const exif = readCaptureExif(bytes);
    assert.equal(exif.konomi.is_caption_composited, true);
    assert.equal(exif.software, 'EPGStation v2.15.0');
    // 再エンコードしたことの確認 (原寸の canvas で品質を下げて収まる)
    assert.equal(env.canvases.length >= 1, true);
});

test('上限に収められないときは例外にする', async () => {
    await assert.rejects(M.fitCaptureDataUrl(M.bytesToDataUrl(jpegOfSize(5000), 'image/jpeg'), 10, makeEnv()), /CaptureTooLarge/);
});

test('ネイティブ: 弾幕が無く EXIF も不要なら取得した data URL をそのまま返す', async () => {
    const native = loadTs(path.resolve(__dirname, '../../client/src/components/video/native/NativeCapture.ts'));
    const frame = { dataUrl: M.bytesToDataUrl(jpegOfSize(1000), 'image/jpeg'), width: 1920, height: 1080 };
    assert.equal(await native.composeNativeCapture(frame, null), frame.dataUrl);
    assert.equal(await native.composeNativeCapture(frame, { width: 0, height: 0 }), frame.dataUrl);
});

test('ネイティブ: 弾幕が無くても EXIF を入れるときは再圧縮せず挿入だけする', async () => {
    const native = loadTs(path.resolve(__dirname, '../../client/src/components/video/native/NativeCapture.ts'));
    const source = jpegOfSize(1000);
    const frame = { dataUrl: M.bytesToDataUrl(source, 'image/jpeg'), width: 1920, height: 1080 };
    const dataUrl = await native.composeNativeCapture(frame, null, { snapshot: liveSnapshot(), software: 'EPGStation v2.15.0' });

    const bytes = M.dataUrlToBytes(dataUrl);
    const exif = readCaptureExif(bytes);
    assert.equal(exif.konomi.is_comment_composited, false);
    assert.equal(exif.konomi.title, '番組名');
    assert.equal(bytes.length > source.length, true);
    assert.equal(exif.software, 'EPGStation v2.15.0');
});

test('ネイティブ: 弾幕があるときだけ Canvas で描き直し、弾幕込みとして書く', async () => {
    const native = loadTs(path.resolve(__dirname, '../../client/src/components/video/native/NativeCapture.ts'));
    const canvases = [];
    const previousDocument = globalThis.document;
    const previousCreateImageBitmap = globalThis.createImageBitmap;
    globalThis.document = {
        createElement: () => {
            const canvas = {
                width: 0,
                height: 0,
                drawn: 0,
                getContext: () => ({
                    drawImage: () => {
                        canvas.drawn += 1;
                    },
                }),
                toBlob: (callback, type) => callback(new Blob([jpegOfSize(900)], { type })),
            };
            canvases.push(canvas);
            return canvas;
        },
    };
    globalThis.createImageBitmap = async () => ({ width: 1920, height: 1080, close() {} });
    try {
        const frame = { dataUrl: M.bytesToDataUrl(jpegOfSize(1000), 'image/jpeg'), width: 1920, height: 1080 };
        const overlay = { width: 1920, height: 1080 };
        const dataUrl = await native.composeNativeCapture(frame, overlay, { snapshot: liveSnapshot(), software: null });

        assert.equal(canvases.length, 1);
        assert.equal(canvases[0].drawn, 2);
        assert.equal(readCaptureExif(M.dataUrlToBytes(dataUrl)).konomi.is_comment_composited, true);
    } finally {
        globalThis.document = previousDocument;
        globalThis.createImageBitmap = previousCreateImageBitmap;
    }
});

test('キャプチャ設定の既定値と形式・メタデータ指定を解決する', () => {
    assert.deepEqual(M.resolveCaptureOutputSettings({}), { format: 'jpeg', embedMetadata: true });
    assert.deepEqual(M.resolveCaptureOutputSettings({ captureFormat: 'png', captureEmbedMetadata: true }), { format: 'png', embedMetadata: false });
    assert.deepEqual(M.resolveCaptureOutputSettings({ captureFormat: 'jpeg', captureEmbedMetadata: false }), { format: 'jpeg', embedMetadata: false });
});

test('保存済み録画スナップショットから番組と対象ファイルの開始時刻を得る', () => {
    const info = M.createOfflineCaptureInfo({ videoId: 42, program: { id: 7, channelId: 12300456, programId: 1230045600078, name: '番組', description: '説明', startAt: 1000, endAt: 3000, videoFiles: [{ id: 41, startAt: 500 }, { id: 42, startAt: 800 }] } }, '局');
    assert.equal(info.recordedId, 7);
    assert.equal(info.videoFileStartAt, 800);
    assert.equal(info.program.eventId, 78);
    assert.equal(info.program.title, '番組');
    assert.equal(info.channelName, '局');
    assert.equal(M.createOfflineCaptureInfo({ videoId: 42, program: null }, null), null);
});

test('ネイティブ PNG は弾幕がなくても変換し EXIF を付けない', async () => {
    const native = loadTs(path.resolve(__dirname, '../../client/src/components/video/native/NativeCapture.ts'));
    const previousDocument = globalThis.document;
    const previousBitmap = globalThis.createImageBitmap;
    const png = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
    globalThis.document = { createElement: () => ({ getContext: () => ({ drawImage() {} }), toBlob: (callback, type) => callback(new Blob([png], { type })) }) };
    globalThis.createImageBitmap = async () => ({ close() {} });
    try {
        const frame = { dataUrl: M.bytesToDataUrl(jpegOfSize(1000), 'image/jpeg'), width: 1920, height: 1080 };
        const result = await native.composeNativeCapture(frame, null, { snapshot: liveSnapshot(), software: null }, 'png');
        assert.match(result, /^data:image\/png;base64,/);
        assert.deepEqual(M.dataUrlToBytes(result), png);
    } finally {
        globalThis.document = previousDocument;
        globalThis.createImageBitmap = previousBitmap;
    }
});

test('録画 ID と動画ファイル ID を EPGS1 メタデータに保持する', () => {
    const snapshot = M.createCaptureSnapshot({ source: 'recorded', capturedAtMs: null, playbackPositionSec: 10, program: null, channelName: null, recordedId: 12, videoFileId: 34 });
    const bundle = M.buildCaptureMetadataBundle(snapshot, { caption: false, superimpose: false, comment: false });
    assert.equal(bundle.epgs.recorded_id, 12);
    assert.equal(bundle.epgs.video_file_id, 34);
});
