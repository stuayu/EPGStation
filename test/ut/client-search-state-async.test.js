'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const test = require('node:test');

// client の TS を transpile して読む (DI デコレータは experimentalDecorators で変換される)
const clientRoot = path.resolve(__dirname, '../../client');
const clientRequire = createRequire(path.resolve(clientRoot, 'package.json'));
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
        if (id.startsWith('@/')) {
            const base = path.resolve(clientRoot, 'src', id.slice(2));
            return base.endsWith('.mjs') ? require(base) : loadTs(`${base}.ts`, cache);
        }
        if (!id.startsWith('.')) return clientRequire(id);
        const base = path.resolve(dir, id);
        if (base.endsWith('.mjs')) return require(base);
        return loadTs(`${base}.ts`, cache);
    };
    new Function('require', 'module', 'exports', outputText)(requireFrom, loaded, loaded.exports);
    return loaded.exports;
}

const loadSearchState = () =>
    loadTs(path.resolve(clientRoot, 'src/model/state/search/SearchState.ts'), new Map()).default;

function deferred() {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

const rule = (id, priority) => ({
    id,
    name: `rule-${id}`,
    isTimeSpecification: false,
    searchOption: { keyword: `kw-${id}`, channelIds: [] },
    reserveOption: { enable: true, allowEndLack: false, priority },
});

const program = id => ({
    id,
    name: `program-${id}`,
    channelId: 1,
    startAt: 0,
    endAt: 60 * 60 * 1000,
    description: null,
    extended: null,
});

/**
 * 外部 API を遅延解決できる Promise のスタブに置き換えた SearchState を作る
 */
function createState(countMode = 'national') {
    const SearchState = loadSearchState();
    const calls = { rulesGet: [], rulesUpdate: [], reservesGets: [], searches: [] };
    const ruleApiModel = {
        get: id => {
            const d = deferred();
            calls.rulesGet.push({ id, d });
            return d.promise;
        },
        update: async (id, option) => {
            calls.rulesUpdate.push({ id, option });
        },
        add: async () => 1,
    };
    const reservesApiModel = {
        gets: option => {
            const d = deferred();
            calls.reservesGets.push({ option, d });
            return d.promise;
        },
    };
    const scheduleApiModel = {
        getScheduleSearch: option => {
            const d = deferred();
            calls.searches.push({ option, d });
            return d.promise;
        },
    };
    const state = new SearchState(
        { findChannel: () => null, getChannels: () => [] },
        { getConfig: () => null },
        scheduleApiModel,
        ruleApiModel,
        reservesApiModel,
        { convertReserveItemsToStateDatas: items => items },
        { getReserveIndex: async () => ({}) },
        { close: () => {} },
        { getSavedValue: () => ({ isHalfWidthDisplayed: false, searchLength: 100 }) },
        { fetchStatus: async () => {}, fetchCounts: async () => {} },
        { getSavedValue: () => ({ countMode }) },
    );
    return { state, calls };
}

test('検索のトル数順にはブラウザ設定の集計範囲を送る', async () => {
    const { state, calls } = createState('local');
    await state.init();
    state.setToruSort('toruCount');
    const search = state.fetchSearchResult();
    assert.equal(calls.searches[0].option.toruSort, 'toruCount');
    assert.equal(calls.searches[0].option.toruDisplayMode, 'local');
    calls.searches[0].d.resolve([]);
    await search;
});

test('ordinary edit flow: init loads the rule and updateRule writes it to the same rule', async () => {
    const { state, calls } = createState();

    const init = state.init(1);
    calls.rulesGet[0].d.resolve(rule(1, 2));
    await init;

    assert.equal(state.isEditingRule(), true);
    assert.equal(state.searchOption.keyword, 'kw-1');

    await state.updateRule();
    assert.equal(calls.rulesUpdate.length, 1);
    assert.equal(calls.rulesUpdate[0].id, 1);
    assert.equal(calls.rulesUpdate[0].option.searchOption.keyword, 'kw-1');
});

test('a late response for a previous rule does not overwrite the newer rule', async () => {
    const { state, calls } = createState();

    const first = state.init(1);
    const second = state.init(2);
    calls.rulesGet[1].d.resolve(rule(2, 4));
    await second;
    calls.rulesGet[0].d.resolve(rule(1, 1));
    await first;

    assert.equal(state.searchOption.keyword, 'kw-2');
    assert.equal(state.reserveOption.priority, 4);

    await state.updateRule();
    assert.equal(calls.rulesUpdate[0].id, 2);
    assert.equal(calls.rulesUpdate[0].option.searchOption.keyword, 'kw-2');
});

test('a stale rule response that arrives before the current one is ignored until the current one lands', async () => {
    const { state, calls } = createState();

    const first = state.init(1);
    const second = state.init(2);
    calls.rulesGet[0].d.resolve(rule(1, 1));
    await first;

    assert.equal(state.searchOption.keyword, null);

    calls.rulesGet[1].d.resolve(rule(2, 3));
    await second;
    assert.equal(state.searchOption.keyword, 'kw-2');
    assert.equal(state.reserveOption.priority, 3);
});

test('a stale rule load failure is swallowed and does not reject the newer init', async () => {
    const { state, calls } = createState();

    const first = state.init(1);
    const second = state.init(2);
    calls.rulesGet[1].d.resolve(rule(2, 2));
    await second;
    calls.rulesGet[0].d.reject(new Error('stale failure'));

    await assert.doesNotReject(first);
    assert.equal(state.searchOption.keyword, 'kw-2');
});

test('a current rule load failure still rejects and the rule is not writable', async () => {
    const { state, calls } = createState();

    const init = state.init(1);
    calls.rulesGet[0].d.reject(new Error('get failed'));

    await assert.rejects(init, /get failed/);
    await assert.rejects(state.updateRule(), /RuleIsNotLoaded/);
    assert.equal(calls.rulesUpdate.length, 0);
});

test('updateRule is refused while the rule is still loading, so defaults are never written over it', async () => {
    const { state, calls } = createState();

    const init = state.init(1);
    await assert.rejects(state.updateRule(), /RuleIsNotLoaded/);
    assert.equal(calls.rulesUpdate.length, 0);

    calls.rulesGet[0].d.resolve(rule(1, 2));
    await init;
    await state.updateRule();
    assert.equal(calls.rulesUpdate.length, 1);
});

test('switching to a new-rule page while a rule is loading drops the late rule', async () => {
    const { state, calls } = createState();

    const first = state.init(1);
    const second = state.init(null);
    calls.rulesGet[0].d.resolve(rule(1, 5));
    await first;
    await second;

    assert.equal(state.isEditingRule(), false);
    assert.equal(state.searchOption.keyword, null);
    await assert.rejects(state.updateRule(), /RuleIdIsNull/);
    assert.equal(calls.rulesUpdate.length, 0);
});

test('a late reserves response for a previous rule is dropped after switching the target', async () => {
    const { state, calls } = createState();

    const init1 = state.init(1);
    calls.rulesGet[0].d.resolve(rule(1, 2));
    await init1;

    const reserves1 = state.fetchRuleReserves();
    const init2 = state.init(2);
    calls.rulesGet[1].d.resolve(rule(2, 2));
    await init2;

    calls.reservesGets[0].d.resolve({ reserves: [{ id: 101 }] });
    await reserves1;

    assert.deepEqual(state.getRuleReservesResult(), []);
});

test('the newer of two reserves requests for the same rule wins', async () => {
    const { state, calls } = createState();

    const init = state.init(1);
    calls.rulesGet[0].d.resolve(rule(1, 2));
    await init;

    const older = state.fetchRuleReserves();
    const newer = state.fetchRuleReserves();
    calls.reservesGets[1].d.resolve({ reserves: [{ id: 2 }] });
    await newer;
    calls.reservesGets[0].d.resolve({ reserves: [{ id: 1 }] });
    await older;

    assert.deepEqual(state.getRuleReservesResult(), [{ id: 2 }]);
});

test('a late search response from a previous target does not replace the current result', async () => {
    const { state, calls } = createState();

    await state.init(null);
    const staleSearch = state.fetchSearchResult();
    await state.init(null);
    calls.searches[0].d.resolve([program(1)]);
    await staleSearch;

    assert.equal(state.getSearchResult(), null);
});

test('the newer of two search requests wins over the older one that resolves last', async () => {
    const { state, calls } = createState();

    await state.init(null);
    const older = state.fetchSearchResult();
    const newer = state.fetchSearchResult();
    calls.searches[1].d.resolve([program(2)]);
    await newer;
    calls.searches[0].d.resolve([program(1)]);
    await older;

    const result = state.getSearchResult();
    assert.equal(result.length, 1);
    assert.equal(result[0].program.id, 2);
});

test('clear() drops a search that is still in flight', async () => {
    const { state, calls } = createState();

    await state.init(null);
    const search = state.fetchSearchResult();
    state.clear();
    calls.searches[0].d.resolve([program(1)]);
    await search;

    assert.equal(state.getSearchResult(), null);
});

test('a current search failure still rejects', async () => {
    const { state, calls } = createState();

    await state.init(null);
    const search = state.fetchSearchResult();
    calls.searches[0].d.reject(new Error('search failed'));

    await assert.rejects(search, /search failed/);
    assert.equal(state.getSearchResult(), null);
});

test('a stale search failure is swallowed and the newer result is kept', async () => {
    const { state, calls } = createState();

    await state.init(null);
    const older = state.fetchSearchResult();
    const newer = state.fetchSearchResult();
    calls.searches[1].d.resolve([program(2)]);
    await newer;
    calls.searches[0].d.reject(new Error('stale search failure'));

    await assert.doesNotReject(older);
    assert.equal(state.getSearchResult()[0].program.id, 2);
});
