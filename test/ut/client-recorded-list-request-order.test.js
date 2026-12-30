'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const test = require('node:test');
const clientRequire = createRequire(path.resolve(__dirname, '../../client/package.json'));
clientRequire('reflect-metadata');
const ts = clientRequire('typescript');

function deferred() {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

const tick = () => new Promise(resolve => setImmediate(resolve));

function transpileClientFile(relativePath) {
    const source = fs.readFileSync(path.resolve(__dirname, '../../client', relativePath), 'utf8');
    return ts.transpileModule(source, {
        compilerOptions: {
            module: ts.ModuleKind.CommonJS,
            target: ts.ScriptTarget.ES2022,
            experimentalDecorators: true,
        },
    }).outputText;
}

function evaluateModule(outputText, requireFn) {
    const module = { exports: {} };
    new Function('require', 'module', 'exports', outputText)(requireFn, module, module.exports);

    return module.exports;
}

// ---------------------------------------------------------------------------
// RecordedState (録画一覧の状態)
// ---------------------------------------------------------------------------

const recordsOf = (ids, total = ids.length) => ({
    total,
    records: ids.map(id => ({ id, name: `番組${id}`, videoFiles: [] })),
});

function loadRecordedState(gets) {
    const exports = evaluateModule(transpileClientFile('src/model/state/recorded/RecordedState.ts'), id => {
        if (id === 'inversify') return clientRequire(id);
        if (id === 'reflect-metadata') return clientRequire(id);
        throw new Error(`Unexpected RecordedState import: ${id}`);
    });
    const recordedApiModel = { gets };
    const recordedUtil = {
        convertRecordedItemToDisplayData: item => ({ recordedItem: item, isSelected: false }),
    };
    const state = new exports.default(recordedApiModel, recordedUtil, {}, {});

    return state;
}

const ids = state => state.getRecorded().map(r => r.recordedItem.id);
const option = offset => ({ isHalfWidth: false, offset, limit: 30 });

test('古い取得の完了が新しい取得より後になっても、新しい取得の結果を保つ (遅い応答)', async () => {
    const first = deferred();
    const second = deferred();
    const requests = [first, second];
    const state = loadRecordedState(() => requests.shift().promise);

    const oldFetch = state.fetchData(option(0));
    const newFetch = state.fetchData(option(30));
    second.resolve(recordsOf([31, 32], 40));
    await newFetch;
    first.resolve(recordsOf([1, 2], 99));
    await oldFetch;

    assert.deepEqual(ids(state), [31, 32]);
    assert.equal(state.getTotal(), 40);
});

test('clearData の後に届いた取得の応答は一覧を復活させない', async () => {
    const reply = deferred();
    const state = loadRecordedState(() => reply.promise);

    const pending = state.fetchData(option(0));
    state.clearData();
    reply.resolve(recordsOf([1, 2], 5));
    await pending;

    assert.deepEqual(ids(state), []);
    assert.equal(state.getTotal(), 0);
});

test('最新の取得が失敗しても、先に発行した古い取得の成功応答で一覧を差し替えない', async () => {
    const baseline = Promise.resolve(recordsOf([1], 1));
    const stale = deferred();
    const latest = deferred();
    const requests = [baseline, stale.promise, latest.promise];
    const state = loadRecordedState(() => requests.shift());
    await state.fetchData(option(0));

    const staleFetch = state.fetchData(option(30));
    const latestFetch = state.fetchData(option(60));
    latest.reject(new Error('latest failed'));
    await assert.rejects(latestFetch, /latest failed/);
    stale.resolve(recordsOf([9], 9));
    await staleFetch;

    assert.deepEqual(ids(state), [1]);
    assert.equal(state.getTotal(), 1);
});

test('setData は進行中の取得より新しい。取得の完了で直前に反映した一覧を消さない', async () => {
    const reply = deferred();
    const state = loadRecordedState(() => reply.promise);

    const pending = state.fetchData(option(0));
    state.setData(recordsOf([7], 1), false);
    reply.resolve(recordsOf([1, 2], 2));
    await pending;

    assert.deepEqual(ids(state), [7]);
    assert.equal(state.getTotal(), 1);
});

test('単独の取得は一覧と総数を反映し、同じ番組の選択状態を引き継ぐ', async () => {
    const requests = [Promise.resolve(recordsOf([1, 2], 2)), Promise.resolve(recordsOf([1, 2, 3], 3))];
    const state = loadRecordedState(() => requests.shift());
    await state.fetchData(option(0));
    state.select(1);

    await state.fetchData(option(0));

    assert.deepEqual(ids(state), [1, 2, 3]);
    assert.equal(state.getTotal(), 3);
    assert.deepEqual(
        state.getRecorded().map(r => r.isSelected),
        [true, false, false],
    );
    assert.equal(state.getSelectedCnt().cnt, 1);
});

// ---------------------------------------------------------------------------
// Recorded.vue (録画一覧の画面)
// ---------------------------------------------------------------------------

function loadRecordedView(services) {
    const emptyComponent = class {};
    const decorators = {
        Component: () => target => target,
        Watch: () => () => {},
        Vue: class {
            $nextTick(callback) {
                return Promise.resolve().then(callback);
            }
        },
        toNative: target => target,
    };
    const container = {
        get: token => services[token],
    };
    const requireFromView = id => {
        if (id === 'vue-facing-decorator') return decorators;
        if (id === '@/model/ModelContainer') return { __esModule: true, default: container };
        if (id === '@/util/Util')
            return {
                __esModule: true,
                default: { getPageNum: () => 1, getFileSizeStr: () => '', move: () => {} },
            };
        if (id === '@/util/FeatureFlags') return { isFeatureEnabled: () => false };
        if (id === '../../../src/util/OfflineUxUtil') return { getOfflineVideoKey: () => 'key' };
        if (id.startsWith('@/')) return { __esModule: true, default: emptyComponent };
        return clientRequire(id);
    };
    const exports = evaluateModule(
        (() => {
            const content = fs.readFileSync(path.resolve(__dirname, '../../client/src/views/Recorded.vue'), 'utf8');
            const script = /<script lang="ts">([\s\S]*?)<\/script>/.exec(content)?.[1];
            assert.ok(script);

            return ts.transpileModule(script, {
                compilerOptions: {
                    module: ts.ModuleKind.CommonJS,
                    target: ts.ScriptTarget.ES2022,
                    experimentalDecorators: true,
                },
            }).outputText;
        })(),
        requireFromView,
    );

    const view = new exports.default();
    view.settingValue = { isHalfWidthDisplayed: false, recordedLength: 30, isShowTableMode: false };

    return view;
}

function viewServices(overrides = {}) {
    const notices = [];
    const scroll = { count: 0 };
    const services = {
        IDlnaBrowseState: { isFeatureAvailable: () => false, fetchStatus: async () => {} },
        IRecordedState: { clearData() {} },
        ISettingStorageModel: { getSavedValue: () => ({}) },
        IScrollPositionState: {
            emitDoneGetData: async () => {
                scroll.count++;
            },
        },
        ISnackbarState: { open: value => notices.push(value) },
        ISocketIOModel: { onUpdateState() {}, offUpdateState() {} },
        IServerConfigModel: { getConfig: () => ({}) },
        ISeriesApiModel: { list: async () => ({ items: [], total: 0 }) },
        ...overrides,
    };

    return { services, notices, scroll };
}

const seriesItem = (id, title) => ({ id, title, normalizedTitle: title });

test('シリーズ一覧: 古いページの応答は後から届いても、新しいページの一覧を上書きしない', async () => {
    const requests = [deferred(), deferred()];
    let calls = 0;
    const { services } = viewServices({
        ISeriesApiModel: { list: () => requests[calls++].promise },
    });
    const view = loadRecordedView(services);

    view.seriesOffset = 0;
    const oldLoad = view.loadSeries();
    view.seriesOffset = 30;
    const newLoad = view.loadSeries();
    requests[1].resolve({ items: [seriesItem(2, '新しいページ')], total: 40 });
    await newLoad;
    requests[0].resolve({ items: [seriesItem(1, '古いページ')], total: 99 });
    await oldLoad;

    assert.deepEqual(
        view.seriesItems.map(item => item.id),
        [2],
    );
    assert.equal(view.seriesTotal, 40);
    assert.equal(view.seriesLoading, false);
});

test('シリーズ一覧: 新しい取得が完了するまで、古い取得の完了で読込中表示を消さない', async () => {
    const requests = [deferred(), deferred()];
    let calls = 0;
    const { services } = viewServices({
        ISeriesApiModel: { list: () => requests[calls++].promise },
    });
    const view = loadRecordedView(services);

    view.seriesOffset = 0;
    const oldLoad = view.loadSeries();
    view.seriesOffset = 30;
    const newLoad = view.loadSeries();
    requests[0].resolve({ items: [seriesItem(1, '古いページ')], total: 99 });
    await oldLoad;
    assert.equal(view.seriesLoading, true);

    requests[1].resolve({ items: [seriesItem(2, '新しいページ')], total: 40 });
    await newLoad;
    assert.equal(view.seriesLoading, false);
});

test('シリーズ一覧: 古い取得の失敗は、新しい取得が成功していれば通知しない', async () => {
    const requests = [deferred(), deferred()];
    let calls = 0;
    const { services, notices } = viewServices({
        ISeriesApiModel: { list: () => requests[calls++].promise },
    });
    const view = loadRecordedView(services);

    view.seriesOffset = 0;
    const oldLoad = view.loadSeries();
    view.seriesOffset = 30;
    const newLoad = view.loadSeries();
    requests[1].resolve({ items: [seriesItem(2, '新しいページ')], total: 40 });
    await newLoad;
    requests[0].reject(new Error('stale failure'));
    await oldLoad;

    assert.equal(notices.length, 0);
    assert.deepEqual(
        view.seriesItems.map(item => item.id),
        [2],
    );
});

test('ルート変更: 古いルートの一覧取得の完了や失敗では、表示解除・スクロール通知・エラー通知をしない', async () => {
    const pending = [deferred(), deferred()];
    let fetchIndex = 0;
    const recordedState = {
        clearData() {},
        getRecorded: () => [],
        getTotal: () => 0,
        fetchData: () => pending[fetchIndex++].promise,
    };
    const { services, notices, scroll } = viewServices({ IRecordedState: recordedState });
    const view = loadRecordedView(services);

    view.$route = { path: '/recorded', query: { page: '1' } };
    view.onUrlChange();
    await tick();
    view.$route = { path: '/recorded', query: { page: '2' } };
    view.onUrlChange();
    await tick();

    pending[1].resolve();
    await tick();
    assert.equal(view.isVisibilityHidden, false);
    assert.equal(scroll.count, 1);

    pending[0].reject(new Error('stale failure'));
    await tick();

    assert.equal(notices.length, 0);
    assert.equal(scroll.count, 1);
});

test('読込完了の通知中にルートが変わったら、古い読込は待ち行列の socket 更新を消費せず、新しい読込に任せる', async () => {
    const replies = [deferred(), deferred(), deferred()];
    let calls = 0;
    const recordedState = loadRecordedState(() => replies[calls++].promise);
    const scrollGate = deferred();
    const scrollGates = [scrollGate];
    const { services } = viewServices({
        IRecordedState: recordedState,
        IScrollPositionState: {
            emitDoneGetData: () => (scrollGates.length > 0 ? scrollGates.shift().promise : Promise.resolve()),
        },
    });
    const view = loadRecordedView(services);

    view.$route = { path: '/recorded', query: { page: '1' } };
    view.onUrlChange();
    await tick();
    await view.onUpdateStatus();
    assert.equal(calls, 1);

    replies[0].resolve(recordsOf([1], 1));
    await tick();

    view.$route = { path: '/recorded', query: { page: '2' } };
    view.onUrlChange();
    await tick();
    assert.equal(calls, 2);

    scrollGate.resolve();
    await tick();
    assert.equal(calls, 2);

    replies[1].resolve(recordsOf([2], 2));
    await tick();
    assert.equal(calls, 3);
    replies[2].resolve(recordsOf([3], 3));
    await tick();

    assert.deepEqual(ids(recordedState), [3]);
    assert.equal(recordedState.getTotal(), 3);
});

test('タイトル表示の変更は読込中なら初回読込を追い越さず、読込完了後に一度だけ取り直す', async () => {
    const replies = [deferred(), deferred()];
    let calls = 0;
    const recordedState = loadRecordedState(() => replies[calls++].promise);
    const { services } = viewServices({ IRecordedState: recordedState });
    const view = loadRecordedView(services);

    view.$route = { path: '/recorded', query: {} };
    view.onUrlChange();
    await tick();
    void view.onChangedTitleDisplay();
    await tick();
    assert.equal(calls, 1);

    replies[0].resolve(recordsOf([1, 2], 2));
    await tick();
    assert.equal(calls, 2);
    replies[1].resolve(recordsOf([1, 2], 2));
    await tick();

    assert.deepEqual(ids(recordedState), [1, 2]);
    assert.equal(calls, 2);
});

test('破棄時は共有の録画一覧を消し、再表示では古い一覧を見せない', async () => {
    const recordedState = loadRecordedState(() => Promise.resolve(recordsOf([1, 2], 2)));
    const { services } = viewServices({ IRecordedState: recordedState });
    const view = loadRecordedView(services);

    view.$route = { path: '/recorded', query: {} };
    view.onUrlChange();
    await tick();
    assert.deepEqual(ids(recordedState), [1, 2]);

    view.beforeUnmount();

    assert.deepEqual(ids(recordedState), []);
    assert.equal(recordedState.getTotal(), 0);
});

test('初回読込中の socket 更新は読込を追い越さず、読込完了後に一度だけ取り直す', async () => {
    const replies = [deferred(), deferred()];
    let calls = 0;
    const recordedState = loadRecordedState(() => replies[calls++].promise);
    const { services, notices } = viewServices({ IRecordedState: recordedState });
    const view = loadRecordedView(services);

    view.$route = { path: '/recorded', query: {} };
    view.onUrlChange();
    await tick();
    assert.equal(calls, 1);

    await view.onUpdateStatus();
    assert.equal(calls, 1);

    replies[0].resolve(recordsOf([1, 2], 2));
    await tick();
    assert.deepEqual(ids(recordedState), [1, 2]);
    assert.equal(view.isVisibilityHidden, false);
    assert.equal(calls, 2);

    replies[1].reject(new Error('socket refresh failed'));
    await tick();
    assert.deepEqual(ids(recordedState), [1, 2]);
    assert.equal(recordedState.getTotal(), 2);
    assert.equal(notices.length, 1);
});

test('socket 更新の取得に失敗しても、表示中の一覧を消さず例外を外へ出さない', async () => {
    let calls = 0;
    const recordedState = loadRecordedState(() => {
        calls++;

        return calls === 1 ? Promise.resolve(recordsOf([1], 1)) : Promise.reject(new Error('socket failed'));
    });
    const { services, notices } = viewServices({ IRecordedState: recordedState });
    const view = loadRecordedView(services);

    view.$route = { path: '/recorded', query: {} };
    view.onUrlChange();
    await tick();
    assert.deepEqual(ids(recordedState), [1]);

    await assert.doesNotReject(view.onUpdateStatus());
    await tick();
    assert.deepEqual(ids(recordedState), [1]);
    assert.equal(recordedState.getTotal(), 1);
    assert.equal(notices.length, 1);
});

test('破棄後に届いた初回読込の応答では、表示解除・スクロール通知・エラー通知をしない', async () => {
    const reply = deferred();
    const recordedState = loadRecordedState(() => reply.promise);
    const { services, notices, scroll } = viewServices({ IRecordedState: recordedState });
    const view = loadRecordedView(services);

    view.isVisibilityHidden = true;
    view.$route = { path: '/recorded', query: {} };
    view.onUrlChange();
    await tick();
    view.beforeUnmount();

    reply.reject(new Error('late failure'));
    await tick();

    assert.equal(notices.length, 0);
    assert.equal(scroll.count, 0);
    assert.equal(view.isVisibilityHidden, true);
});

test('シリーズ一覧: 破棄後に届いた取得の応答では、一覧とエラー通知を更新しない', async () => {
    const reply = deferred();
    const { services, notices } = viewServices({
        ISeriesApiModel: { list: () => reply.promise },
    });
    const view = loadRecordedView(services);

    view.seriesOffset = 0;
    const load = view.loadSeries();
    view.beforeUnmount();

    reply.reject(new Error('late failure'));
    await load;

    assert.equal(notices.length, 0);
    assert.deepEqual(view.seriesItems, []);
});
