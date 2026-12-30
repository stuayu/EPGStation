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

function loadView({ recordedDetailState, dropLogState, snackbarState, scrollState, socketIoModel }) {
    const file = path.resolve(__dirname, '../../client/src/views/RecordedDetail.vue');
    const content = fs.readFileSync(file, 'utf8');
    const source = /<script lang="ts">([\s\S]*?)<\/script>/.exec(content)?.[1];
    assert.ok(source);
    const compiled = ts.transpileModule(source, {
        compilerOptions: {
            module: ts.ModuleKind.CommonJS,
            target: ts.ScriptTarget.ES2022,
            experimentalDecorators: true,
        },
    }).outputText;
    const state = {
        recordedDetailState,
        dropLogState,
        snackbarState,
        scrollState,
        socketIoModel,
        getSavedValue: () => ({ isHalfWidthDisplayed: false }),
    };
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
    const modules = {
        'vue-facing-decorator': decorators,
        '@/model/ModelContainer': {
            default: {
                get: name =>
                    state[
                        name === 'ISettingStorageModel'
                            ? 'getSavedValue'
                            : name.replace(/^I/, '').replace(/Model$/, 'State')
                    ] ?? emptyComponent,
            },
        },
    };
    const module = { exports: {} };
    const requireFromView = id => {
        if (id === '@/util/Util')
            return {
                getRouteString: value => (Array.isArray(value) ? value[0] : value),
            };
        if (id === '@/model/ModelContainer')
            return {
                get: token => {
                    if (token === 'IRecordedDetailState') return recordedDetailState;
                    if (token === 'IDropLogDialogState') return dropLogState;
                    if (token === 'IScrollPositionState') return scrollState;
                    if (token === 'ISnackbarState') return snackbarState;
                    if (token === 'ISocketIOModel') return socketIoModel;
                    if (token === 'ISettingStorageModel')
                        return { getSavedValue: () => ({ isHalfWidthDisplayed: false }) };
                    return emptyComponent;
                },
            };
        if (id === 'vue-facing-decorator') return decorators;
        if (id.startsWith('@/') || id.startsWith('../') || id.startsWith('../../../')) {
            return { __esModule: true, default: emptyComponent, ...emptyComponent };
        }
        return clientRequire(id);
    };
    new Function('require', 'module', 'exports', compiled)(requireFromView, module, module.exports);
    return new module.exports.default();
}

const tick = () => new Promise(resolve => setImmediate(resolve));

test('古いルートの失敗は通知せず、旧要求の完了後にもスクロール通知しない', async () => {
    const pending = [deferred(), deferred()];
    let fetchIndex = 0;
    let clears = 0;
    const notices = [];
    let scrolls = 0;
    const view = loadView({
        recordedDetailState: {
            clearData: () => {
                clears++;
            },
            fetchData: () => pending[fetchIndex++].promise,
        },
        dropLogState: { setName() {}, fetchData: async () => {} },
        snackbarState: { open: value => notices.push(value) },
        scrollState: {
            emitDoneGetData: async () => {
                scrolls++;
            },
        },
        socketIoModel: { onUpdateState() {}, offUpdateState() {} },
    });
    view.settingValue = { isHalfWidthDisplayed: false };
    view.$route = { params: { id: '1' } };
    view.onUrlChange();
    await tick();
    view.$route = { params: { id: '2' } };
    view.onUrlChange();
    await tick();
    pending[1].resolve();
    await tick();
    pending[0].reject(new Error('stale failure'));
    await tick();

    assert.equal(clears, 2);
    assert.equal(notices.length, 0);
    assert.equal(scrolls, 1);
});

test('古いドロップログ応答はルート変更後にダイアログを開かない', async () => {
    const dropLog = deferred();
    let opens = 0;
    const recordedDetailState = {
        getRecorded: () => ({ recordedItem: { id: 1, dropLogFile: { id: 90 } }, display: { name: 'old' } }),
        clearData() {},
        fetchData: async () => {},
    };
    const view = loadView({
        recordedDetailState,
        dropLogState: { setName() {}, fetchData: () => dropLog.promise },
        snackbarState: {
            open: () => {
                opens++;
            },
        },
        scrollState: { emitDoneGetData: async () => {} },
        socketIoModel: { onUpdateState() {}, offUpdateState() {} },
    });
    view.settingValue = { isHalfWidthDisplayed: false };
    view.$route = { params: { id: '1' } };
    const pending = view.showDropLog();
    view.$route = { params: { id: '2' } };
    view.onUrlChange();
    await tick();
    dropLog.resolve();
    await pending;
    assert.equal(view.isOpenDropLogDialog, false);
    assert.equal(opens, 0);
});

test('共有ドロップログ状態も古い要求の応答で新しい録画を上書きしない', async () => {
    const sourcePath = path.resolve(__dirname, '../../client/src/model/state/dropLog/DropLogDialogState.ts');
    const source = fs.readFileSync(sourcePath, 'utf8');
    const outputText = ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const oldReply = deferred();
    const newReply = deferred();
    const module = { exports: {} };
    const requireFromState = id => {
        if (id === 'inversify') return clientRequire(id);
        if (id.endsWith('IRecordedApiModel') || id.endsWith('IDropLogDialogState')) return {};
        if (id === 'reflect-metadata') return clientRequire(id);
        throw new Error(`Unexpected DropLogDialogState import: ${id}`);
    };
    new Function('require', 'module', 'exports', outputText)(requireFromState, module, module.exports);
    let requestIndex = 0;
    const state = new module.exports.default({
        get: () => [oldReply, newReply][requestIndex++].promise,
    });
    state.setName('古い録画');
    const oldFetch = state.fetchData(1);
    state.setName('新しい録画');
    const newFetch = state.fetchData(2);
    newReply.resolve('新しい録画のドロップログ');
    await newFetch;
    oldReply.resolve('古い録画のドロップログ');
    await oldFetch;
    assert.equal(state.getName(), '新しい録画');
    assert.equal(state.getDropLog(), '新しい録画のドロップログ');
});
