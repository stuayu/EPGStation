'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const test = require('node:test');

const clientRequire = createRequire(path.resolve(__dirname, '../../client/package.json'));
const ts = clientRequire('typescript');
const cache = new Map();

function load(file) {
    if (cache.has(file)) return cache.get(file).exports;
    const { outputText } = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
        compilerOptions: {
            module: ts.ModuleKind.CommonJS,
            target: ts.ScriptTarget.ES2022,
            experimentalDecorators: true,
        },
    });
    const loaded = { exports: {} };
    cache.set(file, loaded);
    const requireFrom = id => {
        if (id === 'inversify') return { injectable: () => () => {}, inject: () => () => {} };
        if (id.startsWith('.') === false) return clientRequire(id);
        const base = path.resolve(path.dirname(file), id);
        return fs.existsSync(`${base}.ts`) ? load(`${base}.ts`) : {};
    };
    new Function('require', 'module', 'exports', outputText)(requireFrom, loaded, loaded.exports);
    return loaded.exports;
}

const State = load(
    path.resolve(__dirname, '../../client/src/model/state/dashboard/DashboardContinueWatchingState.ts'),
).default;

const video = id => [{ id: id * 10, type: 'ts' }];
const recorded = id => ({ id, name: `録画${id}`, videoFiles: video(id), series: { seriesId: 1 } });
const history = (id, status) => ({
    recordedId: id,
    videoFileId: id * 10,
    status,
    position: 1,
    duration: 10,
    updatedAt: 1,
    recorded: recorded(id),
});
const recording = id => ({
    recordedId: id,
    qualityLevel: 'verified-normal',
    source: 'local',
    status: 'unwatched',
    videoFiles: video(id),
});
const episode = (number, watchStatus, id) => ({
    episodeId: number,
    number,
    title: null,
    watchStatus,
    broadcasts: [{ broadcastId: number, startAt: number, recordings: [recording(id)] }],
});

function setup() {
    const ctx = { watching: [], failNextUp: false, gate: null, nextUpCalls: 0 };
    const state = new State(
        {
            getWatchHistories: async ({ status }) => ({
                records: status === 'watching' ? ctx.watching : [history(1, 'watched')],
            }),
        },
        {
            getNextUp: async () => {
                ctx.nextUpCalls++;
                if (ctx.gate !== null) await ctx.gate;
                if (ctx.failNextUp === true) throw new Error('next-up');
                return { currentSeriesId: 1, series: [recorded(2)] };
            },
            get: async id => recorded(id),
        },
        { getEpisodes: async () => ({ episodes: [episode(1, 'watched', 1), episode(2, 'unwatched', 2)] }) },
        { getConfig: () => ({ featureFlags: {} }) },
        { getSavedValue: () => ({ isHalfWidthDisplayed: true }) },
    );
    return { state, ctx };
}
const ids = state => state.getNextEpisodes().map(item => item.recorded.id);

test('次話を見始めたら再取得を待たずに次話の一覧から除く', async t => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000000 });
    const { state, ctx } = setup();
    await state.fetchData();
    assert.deepEqual(ids(state), [2]);
    ctx.watching = [history(2, 'watching')];
    t.mock.timers.setTime(1006000);
    await state.fetchData();
    assert.deepEqual(ids(state), []);
    assert.equal(ctx.nextUpCalls, 1);
    state.invalidate();
});

test('次話の取得に失敗したら次回に再試行し、成功すれば表示する', async t => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000000 });
    const { state, ctx } = setup();
    ctx.failNextUp = true;
    await state.fetchData();
    assert.deepEqual(ids(state), []);
    ctx.failNextUp = false;
    t.mock.timers.tick(60000);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(ids(state), [2]);
    assert.equal(ctx.nextUpCalls, 2);
    state.invalidate();
});

test('次話の取得中に離れても、戻ったら 60 秒待たずに取り直す', async t => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000000 });
    const { state, ctx } = setup();
    let release;
    ctx.gate = new Promise(resolve => (release = resolve));
    const first = state.fetchData();
    await new Promise(resolve => setImmediate(resolve));
    state.invalidate();
    release();
    await first;
    assert.deepEqual(ids(state), []);
    ctx.gate = null;
    t.mock.timers.setTime(1001000);
    await state.fetchData();
    assert.deepEqual(ids(state), [2]);
    state.invalidate();
});
