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

const Q = loadTs(path.resolve(__dirname, '../../client/src/model/state/captures/CaptureLibraryQuery.ts'));

const JST_DAY_START = Date.parse('2026-11-01T00:00:00+09:00');

test('画面の日付 (JST) は 1 日の始まりと終わりの UNIX ms へ直し、不正な形式は無視する', () => {
    assert.equal(Q.parseJstDayStartMs('2026-11-01'), JST_DAY_START);
    assert.equal(Q.parseJstDayEndMs('2026-11-01'), JST_DAY_START + 24 * 60 * 60 * 1000 - 1);
    assert.equal(Q.parseJstDayStartMs('2026/11/01'), undefined);
    assert.equal(Q.parseJstDayStartMs(''), undefined);
});

test('フィルタは空の条件を送らず、入力の前後空白を落とす', () => {
    const filter = { ...Q.createDefaultCaptureFilter(), title: '  ドラマ ', seriesTitle: '   ', capturedFrom: '2026-11-01', favoriteOnly: true };
    const option = Q.toCaptureListOption(filter, 48, 24);
    assert.deepEqual(option, {
        sort: 'capturedAt',
        order: 'desc',
        offset: 48,
        limit: 24,
        title: 'ドラマ',
        favorite: true,
        capturedFrom: JST_DAY_START,
    });
});

test('アルバムから開くと完全一致の条件になる (話数は番号も含む)', () => {
    const base = { label: 'x', count: 1, coverCaptureId: 1, latestCapturedAt: 1, title: null, seriesTitle: null, episodeNumber: null };
    assert.deepEqual(Q.resolveAlbumListOption({ ...base, by: 'series', seriesTitle: 'ABC' }), { seriesTitleExact: 'ABC' });
    assert.deepEqual(Q.resolveAlbumListOption({ ...base, by: 'program', title: '番組' }), { titleExact: '番組' });
    assert.deepEqual(Q.resolveAlbumListOption({ ...base, by: 'episode', seriesTitle: 'ABC', episodeNumber: 2 }), {
        seriesTitleExact: 'ABC',
        episodeNumber: 2,
    });
    const filter = { ...Q.createDefaultCaptureFilter(), seriesTitle: '無関係', album: { ...base, by: 'series', seriesTitle: 'ABC' } };
    const option = Q.toCaptureListOption(filter, 0);
    assert.equal(option.seriesTitleExact, 'ABC');
    assert.equal(option.seriesTitle, '無関係');
});

test('録画への遷移先は位置が確定したときだけ position を付ける', () => {
    assert.deepEqual(Q.buildCaptureWatchRoute({ recordedId: 7, videoFileId: 9, playbackPosition: 300.7, matchedBy: 'capture' }), {
        path: '/recorded/watch',
        query: { recordedId: '7', videoId: '9', position: '300' },
    });
    assert.deepEqual(Q.buildCaptureWatchRoute({ recordedId: 7, videoFileId: null, playbackPosition: null, matchedBy: 'program' }), {
        path: '/recorded/watch',
        query: { recordedId: '7' },
    });
});

test('日時は JST で表示し、表示名は番組名 → シリーズ → 局の順、保存名は撮影日時と id から作る', () => {
    assert.equal(Q.formatCaptureDateTime(Date.parse('2026-11-28T12:34:56Z')), '2026/11/28 21:34');
    assert.equal(Q.formatCaptureDateTime(null), '-');
    assert.equal(Q.buildCaptureTitleLabel({ id: 3, title: '番組', seriesTitle: 'S', channelName: 'C' }), '番組');
    assert.equal(Q.buildCaptureTitleLabel({ id: 3, title: null, seriesTitle: 'S', channelName: 'C' }), 'S');
    assert.equal(Q.buildCaptureTitleLabel({ id: 3, title: null, seriesTitle: null, channelName: null }), 'キャプチャ 3');
    assert.equal(
        Q.buildCaptureDownloadName({ id: 12, mimeType: 'image/png', capturedAt: Date.parse('2026-11-28T12:34:56Z') }),
        'capture_20261128-213456_12.png',
    );
});

test('選択の切り替えは追加と解除を行う', () => {
    assert.deepEqual(Q.toggleCaptureSelection([1], 2), [1, 2]);
    assert.deepEqual(Q.toggleCaptureSelection([1, 2], 1), [2]);
});
