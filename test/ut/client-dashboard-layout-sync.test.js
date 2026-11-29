'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const test = require('node:test');
const clientRequire = createRequire(path.resolve(__dirname, '../../client/package.json'));
clientRequire('reflect-metadata');
const ts = clientRequire('typescript');
const loaded = new Map();

function load(file) {
    if (loaded.has(file)) return loaded.get(file).exports;
    const source = fs.readFileSync(file, 'utf8');
    const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
    const module = { exports: {} };
    loaded.set(file, module);
    const requireFrom = id => id.startsWith('.') ? load(path.resolve(path.dirname(file), `${id}.ts`)) : clientRequire(id);
    new Function('require', 'module', 'exports', outputText)(requireFrom, module, module.exports);
    return module.exports;
}

const storagePath = path.resolve(__dirname, '../../client/src/model/storage/dashboard/DashboardLayoutStorageModel.ts');
const syncPath = path.resolve(__dirname, '../../client/src/model/storage/dashboard/DashboardLayoutSyncModel.ts');
const DashboardLayoutStorageModel = load(storagePath).default;
const DashboardLayoutSyncModel = load(syncPath).default;
const layout = type => ({ schemaVersion: 1, revision: 0, widgets: [{ id: `${type}-id`, type, x: 0, y: 0, w: 1, h: 1, settings: {}, settingsSchemaVersion: 1 }] });
const entry = (mode = 'inherit', type = null, revision = 0) => ({
    mode,
    layout: type === null ? null : layout(type),
    baseDefaultRevision: null,
    updatedAt: 0,
    revision,
});
const response = (authMode, personal = {}) => {
    const inherited = { desktop: entry(), tablet: entry(), mobile: entry() };
    const values = { ...inherited, ...personal };
    const defaults = { schemaVersion: 1, revision: 0, layouts: { desktop: layout('section'), tablet: layout('section'), mobile: layout('section') }, updatedAt: 0, updatedBy: null };
    return {
        authMode,
        defaults,
        personal: values,
        effective: Object.fromEntries(Object.entries(values).map(([device, value]) => [device, {
            source: value.mode === 'custom' ? 'personal' : 'builtin',
            revision: value.revision,
            layout: value.layout ?? defaults.layouts[device],
        }])),
    };
};
const makeStorage = () => {
    const values = new Map();
    return new DashboardLayoutStorageModel({
        getItem: key => values.get(key) ?? null,
        setItem: (key, value) => values.set(key, value),
        removeItem: key => values.delete(key),
    });
};

test('layout cache is partitioned by server path and authenticated user', () => {
    global.window = { location: { href: 'http://localhost/' } };
    const storage = makeStorage();
    storage.setScope('http://epg.example/one/', true, 1);
    storage.setDevice('desktop', entry('custom', 'storage'), true);
    storage.setScope('http://epg.example/one/', true, 2);
    assert.equal(storage.get().layouts.desktop.mode, 'inherit');
    storage.setScope('http://epg.example/two/', true, 1);
    assert.equal(storage.get().layouts.desktop.mode, 'inherit');
    storage.setScope('http://epg.example/one/', true, 1);
    assert.equal(storage.get().layouts.desktop.layout.widgets[0].type, 'storage');
});

test('expired authentication switches to anonymous storage without showing the prior user layout', async () => {
    global.window = { location: { href: 'http://localhost/' } };
    const storage = makeStorage();
    storage.setScope('http://epg.example/', true, 7);
    storage.setDevice('desktop', entry('custom', 'storage'), false);
    storage.useAnonymousScope();
    storage.setDevice('desktop', entry('custom', 'section'), false);
    storage.setScope('http://epg.example/', true, 7);
    const sync = new DashboardLayoutSyncModel({ get: async () => ({ data: response('anonymous') }) }, storage);
    const loadedResponse = await sync.load();
    assert.equal(loadedResponse.authMode, 'anonymous');
    assert.equal(loadedResponse.personal.desktop.layout.widgets[0].type, 'section');
});

test('offline pending edits survive and a real 409 retains both local and server versions until resolution', async () => {
    global.window = { location: { href: 'http://localhost/' }, addEventListener() {}, removeEventListener() {} };
    const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { onLine: false } });
    const storage = makeStorage();
    storage.setScope('http://epg.example/', true, 9);
    let server = response('authenticated');
    const writes = [];
    const repository = {
        get: async () => ({ data: structuredClone(server) }),
        put: async (_url, body) => {
            writes.push(body);
            if (writes.length === 1) {
                const conflict = response('authenticated', { desktop: entry('custom', 'recording', 1) });
                throw { response: { status: 409, data: conflict } };
            }
            server = response('authenticated', { desktop: { ...body.changes.desktop, revision: 2, updatedAt: 10 } });
            return { data: structuredClone(server) };
        },
    };
    const sync = new DashboardLayoutSyncModel(repository, storage);
    await sync.load();
    const local = { ...entry('custom', 'storage'), revision: 0 };
    assert.equal(await sync.saveDevice('desktop', local, 0), null);
    assert.deepEqual(storage.get().pending, ['desktop']);
    assert.equal(storage.get().layouts.desktop.layout.widgets[0].type, 'storage');

    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { onLine: true } });
    await sync.syncPending();
    const conflict = sync.getConflict('desktop');
    assert.equal(conflict.local.layout.widgets[0].type, 'storage');
    assert.equal(conflict.server.layout.widgets[0].type, 'recording');
    assert.deepEqual(storage.get().pending, ['desktop']);

    await sync.resolveConflict('desktop', 'keepLocal');
    assert.equal(writes.length, 2);
    assert.equal(writes[1].changes.desktop.baseRevision, 1);
    assert.equal(storage.get().conflicts.desktop, undefined);
    assert.deepEqual(storage.get().pending, []);
    if (previousNavigator === undefined) delete globalThis.navigator;
    else Object.defineProperty(globalThis, 'navigator', previousNavigator);
});

test('reload renders anonymous custom layouts while inheriting other devices', async () => {
    global.window = { location: { href: 'http://localhost/' } };
    const storage = makeStorage();
    const repository = { get: async () => ({ data: response('anonymous') }) };
    const sync = new DashboardLayoutSyncModel(repository, storage);
    sync.setScope('http://epg.example/', false, null);
    await sync.load();
    await sync.saveDevice('desktop', entry('custom', 'storage'), 0);

    const loaded = await sync.load();
    assert.equal(loaded.effective.desktop.source, 'personal');
    assert.equal(loaded.effective.desktop.layout.widgets[0].type, 'storage');
    assert.equal(loaded.effective.mobile.source, 'builtin');

    await sync.resetDevice('desktop');
    assert.equal((await sync.load()).effective.desktop.source, 'builtin');
});
