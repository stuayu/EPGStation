'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const test = require('node:test');

// client の TS を transpile して読む (DI デコレータは experimentalDecorators で変換される)
const clientRequire = createRequire(path.resolve(__dirname, '../../client/package.json'));
const ts = clientRequire('typescript');
clientRequire('reflect-metadata');

function loadTs(absolutePath, cache) {
    if (cache.has(absolutePath)) return cache.get(absolutePath).exports;
    const source = fs.readFileSync(absolutePath, 'utf8');
    const { outputText } = ts.transpileModule(source, {
        compilerOptions: {
            module: ts.ModuleKind.CommonJS,
            target: ts.ScriptTarget.ES2022,
            experimentalDecorators: true,
        },
    });
    const loaded = { exports: {} };
    cache.set(absolutePath, loaded);
    const dir = path.dirname(absolutePath);
    const requireFrom = id => {
        if (!id.startsWith('.')) return clientRequire(id);
        const base = path.resolve(dir, id);
        if (base.endsWith('.mjs')) return require(base);
        return loadTs(`${base}.ts`, cache);
    };
    new Function('require', 'module', 'exports', outputText)(requireFrom, loaded, loaded.exports);
    return loaded.exports;
}

const loadToruState = () =>
    loadTs(path.resolve(__dirname, '../../client/src/model/state/toru/ToruState.ts'), new Map()).default;

const countItem = (programId, count) => ({
    programId,
    count,
    highlightBase: 10,
    ratio: count / 10,
    popularityLevel: 'normal',
    regionId: 23,
    groupId: 1,
    updatedAt: 0,
    stale: false,
});

/**
 * テスト用の偽 API。本番の取得処理には入れない (client 側のフィクスチャはこのテストだけで使う)
 */
function fakeApi(handler) {
    const calls = [];
    return {
        calls,
        getCounts: async programIds => {
            calls.push([...programIds]);
            return handler(programIds);
        },
        getStatus: async () => ({
            enabled: true,
            updatedAt: null,
            stale: false,
            refreshing: false,
            regions: [23],
            lastError: null,
        }),
        getRanking: async () => ({ total: 0, items: [] }),
        refresh: async () => ({ accepted: true, refreshing: true, retryAfterMs: null }),
    };
}

test('未取得の番組だけ問い合わせ、取得済みは再取得しない', async () => {
    const ToruState = loadToruState();
    const api = fakeApi(ids => ({
        updatedAt: 0,
        stale: false,
        items: ids.filter(id => id !== 3).map(id => countItem(id, id * 2)),
    }));
    const state = new ToruState(api);
    await state.fetchCounts([1, 2, 3]);
    assert.deepEqual(api.calls, [[1, 2, 3]]);
    assert.equal(state.getCount(1).count, 2);
    assert.equal(state.getCount(3), undefined, '照合できない番組は未取得のまま');
    await state.fetchCounts([1, 2, 3]);
    assert.equal(api.calls.length, 1, '照合不能の再試行間隔内も再取得しない');
});

test('0 トルは取得済み、未取得 (undefined) とは区別される', async () => {
    const ToruState = loadToruState();
    const state = new ToruState(
        fakeApi(ids => ({ updatedAt: 0, stale: false, items: ids.map(id => countItem(id, 0)) })),
    );
    await state.fetchCounts([9]);
    assert.equal(state.getCount(9).count, 0);
    assert.equal(state.getCount(10), undefined);
});

test('大量の番組は上限ごとに分割して取得し、変更は番組 ID で通知する', async () => {
    const ToruState = loadToruState();
    const ids = Array.from({ length: 1200 }, (_, i) => i + 1);
    const api = fakeApi(chunk => ({ updatedAt: 0, stale: false, items: chunk.map(id => countItem(id, 1)) }));
    const state = new ToruState(api);
    const notified = [];
    state.addChangeListener(programIds => notified.push(...programIds));
    await state.fetchCounts(ids);
    assert.equal(api.calls.length, 3);
    assert.ok(api.calls.every(chunk => chunk.length <= 500));
    assert.equal(notified.length, 1200);
});

test('同じ番組の同時取得は 1 回にまとめる', async () => {
    const ToruState = loadToruState();
    let release;
    const gate = new Promise(resolve => (release = resolve));
    const api = fakeApi(async ids => {
        await gate;
        return { updatedAt: 0, stale: false, items: ids.map(id => countItem(id, 5)) };
    });
    const state = new ToruState(api);
    const first = state.fetchCounts([7]);
    const second = state.fetchCounts([7]);
    release();
    await Promise.all([first, second]);
    assert.equal(api.calls.length, 1);
});

test('通信失敗時はキャッシュを変えず、例外を呼び出し側へ返す', async () => {
    const ToruState = loadToruState();
    let fail = false;
    const api = fakeApi(ids => {
        if (fail) throw new Error('timeout');
        return { updatedAt: 0, stale: false, items: ids.map(id => countItem(id, 4)) };
    });
    const state = new ToruState(api);
    await state.fetchCounts([1]);
    fail = true;
    await assert.rejects(state.fetchCounts([1], { force: true }), /timeout/);
    assert.equal(state.getCount(1).count, 4, '失敗しても既存の値を消さない');
});

test('トル数機能が無効なら問い合わせず、状態は既定で有効扱い', async () => {
    const ToruState = loadToruState();
    const api = fakeApi(() => ({ updatedAt: 0, stale: false, items: [] }));
    api.getStatus = async () => ({
        enabled: false,
        updatedAt: null,
        stale: false,
        refreshing: false,
        regions: [],
        lastError: null,
    });
    const state = new ToruState(api);
    assert.equal(state.isEnabled(), true);
    await state.fetchStatus(true);
    assert.equal(state.isEnabled(), false);
    await state.fetchCounts([1]);
    assert.equal(api.calls.length, 0);
});

test('全件の取り直しは 10 分以内に再実行しない', async () => {
    const ToruState = loadToruState();
    const api = fakeApi(ids => ({ updatedAt: 0, stale: false, items: ids.map(id => countItem(id, 1)) }));
    const state = new ToruState(api);
    await state.fetchCounts([1, 2]);
    await state.refreshAll();
    await state.refreshAll();
    // 初回の取得 1 回 + 全件の取り直し 1 回だけ (2 回目の refreshAll は省略される)
    assert.equal(api.calls.length, 2);
});

test('Gガイドの負のIDはトル数APIに送らず通常番組の取得を継続する', async () => {
    const ToruState = loadToruState();
    const api = fakeApi(ids => ({ updatedAt: 0, stale: false, items: ids.map(id => countItem(id, 2)) }));
    const state = new ToruState(api);
    await state.fetchCounts([-10, 8]);
    await state.fetchCounts([-10, 8], { force: true });
    assert.deepEqual(api.calls, [[8], [8]]);
});
