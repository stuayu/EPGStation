'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const test = require('node:test');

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

test('ランキングの次ページ・予約再同期で期間の基準時刻を固定する', async () => {
    const RankingState = loadTs(
        path.resolve(__dirname, '../../client/src/model/state/ranking/RankingState.ts'),
        new Map(),
    ).default;
    const previousNow = Date.now;
    let now = new Date(2026, 10, 29, 23, 59, 59).getTime();
    Date.now = () => now;
    try {
        const queries = [];
        const api = {
            getRanking: async query => {
                queries.push(query);
                return {
                    total: 40,
                    items: Array.from({ length: query.limit }, (_, i) => ({ program: { id: query.offset + i } })),
                };
            },
        };
        const state = new RankingState(api, { putCounts() {} }, { getSavedValue: () => ({ countMode: 'national' }) });
        await state.fetchFirst();
        now += 2000;
        await state.fetchMore();
        await state.refreshLoaded();
        assert.equal(queries.length, 3);
        assert.equal(queries[0].startAt, queries[1].startAt);
        assert.equal(queries[0].endAt, queries[1].endAt);
        assert.equal(queries[0].startAt, queries[2].startAt);
        assert.equal(queries[0].endAt, queries[2].endAt);
        assert.equal(queries[0].toruDisplayMode, 'national');
    } finally {
        Date.now = previousNow;
    }
});

test('ランキング API に地域別の集計範囲を渡す', async () => {
    const RankingState = loadTs(
        path.resolve(__dirname, '../../client/src/model/state/ranking/RankingState.ts'),
        new Map(),
    ).default;
    let query;
    const state = new RankingState(
        { getRanking: async value => { query = value; return { total: 0, items: [] }; } },
        { putCounts() {} },
        { getSavedValue: () => ({ countMode: 'local' }) },
    );
    await state.fetchFirst();
    assert.equal(query.toruDisplayMode, 'local');
});
