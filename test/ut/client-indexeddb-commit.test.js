'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');

function loadStorage(file, indexedDB, named = false, caches) {
    const source = fs.readFileSync(path.join(__dirname, '../../client/src', file), 'utf8');
    const { outputText } = ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    });
    const loaded = { exports: {} };
    const dependency = id => path.basename(id) === 'IndexedDbTransaction'
        ? loadStorage('util/IndexedDbTransaction.ts', indexedDB, true)
        : require(path.join(__dirname, '../../dist/util', path.basename(id)));
    new Function('require', 'module', 'exports', 'indexedDB', 'caches', outputText)(dependency, loaded, loaded.exports, indexedDB, caches);
    return named ? loaded.exports : loaded.exports.default;
}

function fakeDatabase() {
    const transactions = [];
    const db = {
        closed: 0,
        close() { this.closed++; },
        transaction(_store, mode) {
            const tx = { mode, error: null };
            const store = {
                transaction: tx,
                get: () => (tx.read = {}),
                getAll: () => (tx.read = {}),
                put: () => (tx.write = {}),
                delete: key => { (tx.deletions ??= []).push(key); return {}; },
                clear: () => (tx.write = {}),
            };
            tx.objectStore = () => store;
            transactions.push(tx);
            return tx;
        },
    };
    return {
        db,
        transactions,
        indexedDB: {
            open() {
                const request = { result: db };
                queueMicrotask(() => request.onsuccess());
                return request;
            },
        },
    };
}

const flush = () => new Promise(resolve => setImmediate(resolve));

test('API キャッシュの LRU 更新は取得成功のあとに abort すると失敗として返る', async () => {
    const fake = fakeDatabase();
    const cache = loadStorage('util/OfflineApiCache.ts', fake.indexedDB);
    const pending = cache.get('record');
    const rejected = assert.rejects(pending, /abort after read/);
    await flush();
    const [tx] = fake.transactions;
    tx.read.result = { key: 'record' };
    tx.read.onsuccess();
    tx.error = new Error('abort after read');
    tx.onabort();
    await rejected;
    assert.equal(fake.db.closed, 1);
});

test('オフライン録画は個別書き込みの成功後もコミットを待つ', async () => {
    const fake = fakeDatabase();
    const storage = loadStorage('services/OfflineVideoStorage.ts', fake.indexedDB);
    let completed = false;
    const pending = storage.put({ key: 'video:1', videoId: 1, generationId: 'generation' }).then(() => { completed = true; });
    await flush();
    const [tx] = fake.transactions;
    tx.write.onsuccess?.();
    await flush();
    assert.equal(completed, false);
    tx.oncomplete();
    await pending;
    assert.equal(completed, true);
});

test('API キャッシュは退避候補の読み込み・削除・書き込みを同じ readwrite で行う', async () => {
    const fake = fakeDatabase();
    const cache = loadStorage('util/OfflineApiCache.ts', fake.indexedDB);
    const pending = cache.put({ key: 'record', url: '/api/recorded', user: 'test', response: {}, savedAt: 1 });
    await flush();
    const [tx] = fake.transactions;
    assert.equal(tx.mode, 'readwrite');
    tx.read.result = [];
    tx.read.onsuccess();
    assert.ok(tx.write);
    tx.oncomplete();
    await pending;
    assert.equal(fake.transactions.length, 1);
});


test('容量超過で abort した書き込みは新しい transaction で最古の1件を退避する', async () => {
    const fake = fakeDatabase();
    const cache = loadStorage('util/OfflineApiCache.ts', fake.indexedDB);
    const pending = cache.put({ key: 'new', url: '/api/recorded', user: 'test', response: {}, savedAt: 3 });
    const rows = [{ key: 'older', savedAt: 1, size: 1 }, { key: 'newer', savedAt: 2, size: 1 }];
    await flush();
    const [first] = fake.transactions;
    first.read.result = rows;
    first.read.onsuccess();
    first.error = new DOMException('quota', 'QuotaExceededError');
    first.onabort();
    await flush();
    const [, second] = fake.transactions;
    second.read.result = rows;
    second.read.onsuccess();
    assert.deepEqual(second.deletions, ['older']);
    second.oncomplete();
    await pending;
    assert.equal(fake.db.closed, 2);
});


test('オフライン録画の削除でメタデータが abort すると映像を消さない', async () => {
    const fake = fakeDatabase();
    const deleted = [];
    const asset = { url: 'http://127.0.0.1/local/offline/1/generation/playlist.m3u8' };
    const storage = loadStorage('services/OfflineVideoStorage.ts', fake.indexedDB, false, {
        open: async () => ({ keys: async () => [asset], delete: async key => deleted.push(key) }),
    });
    const pending = storage.delete({ key: 'video:1', videoId: 1, generationId: 'generation' });
    const rejected = assert.rejects(pending, /abort before deletion/);
    await flush();
    const [tx] = fake.transactions;
    tx.error = new Error('abort before deletion');
    tx.onabort();
    await rejected;
    assert.deepEqual(deleted, []);
});
