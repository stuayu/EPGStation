'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { resolveImportWatchConfig } = require('../../dist/model/recorded/import/ImportWatchConfig');
const { planImportReconcile } = require('../../dist/model/recorded/import/ImportWatchReconciler');

const base = overrides => ({
    ...resolveImportWatchConfig({}),
    enabled: true,
    ...overrides,
});
const NOW = 1_000_000_000_000;
const file = (id, overrides = {}) => ({
    videoFileId: id,
    parentDirectoryName: 'edcb',
    importStatus: null,
    importStatusAt: null,
    exists: true,
    ...overrides,
});
const dirs = (overrides = {}) => new Map([['edcb', { configured: true, accessible: true, ...overrides }]]);

test('実効設定: 既定値・範囲・不正値', () => {
    assert.deepEqual(resolveImportWatchConfig({}), {
        enabled: false,
        intervalSec: 300,
        realtime: true,
        onMissing: 'mark',
        missingGraceSec: 3600,
        onDirRemoved: 'keep',
    });
    const resolved = resolveImportWatchConfig({
        importWatch: true,
        importWatchIntervalSec: 5,
        importWatchRealtime: false,
        importWatchOnMissing: 'delete',
        importWatchMissingGraceSec: 99999999999,
        importWatchOnDirRemoved: 'delete',
    });
    assert.equal(resolved.enabled, true);
    assert.equal(resolved.intervalSec, 30);
    assert.equal(resolved.realtime, false);
    assert.equal(resolved.onMissing, 'delete');
    assert.equal(resolved.missingGraceSec, 30 * 86400);
    assert.equal(resolved.onDirRemoved, 'delete');
    assert.equal(resolveImportWatchConfig({ importWatchIntervalSec: Number.NaN, importWatchMissingGraceSec: 0 }).intervalSec, 300);
    assert.equal(resolveImportWatchConfig({ importWatchMissingGraceSec: 0 }).missingGraceSec, 0);
    assert.equal(resolveImportWatchConfig({ importWatchOnMissing: 'nonsense', importWatchOnDirRemoved: 'x' }).onMissing, 'mark');
});

test('存在するファイルは何もしない。印が付いていたら正常へ戻す', () => {
    assert.deepEqual(planImportReconcile([file(1)], dirs(), base(), NOW), []);
    assert.deepEqual(planImportReconcile([file(1, { importStatus: 'missing', importStatusAt: 1 })], dirs(), base(), NOW), [
        { videoFileId: 1, action: { kind: 'clear' } },
    ]);
});

test('無くなったファイルは印を付けて残す (mark)。すでに印があれば何もしない', () => {
    const plan = planImportReconcile([file(1, { exists: false })], dirs(), base(), NOW);
    assert.deepEqual(plan, [{ videoFileId: 1, action: { kind: 'mark', status: 'missing', at: NOW } }]);
    assert.deepEqual(planImportReconcile([file(1, { exists: false, importStatus: 'missing', importStatusAt: 1 })], dirs(), base(), NOW), []);
});

test('onMissing = delete は、印を付けてから猶予が過ぎるまで削除しない', () => {
    const config = base({ onMissing: 'delete', missingGraceSec: 600 });
    const recent = file(1, { exists: false, importStatus: 'missing', importStatusAt: NOW - 599_000 });
    const old = file(2, { exists: false, importStatus: 'missing', importStatusAt: NOW - 600_000 });
    const plan = planImportReconcile([recent, old], dirs(), config, NOW);
    assert.deepEqual(plan, [{ videoFileId: 2, action: { kind: 'delete', reason: 'missing' } }]);
    // 最初に見つからなかったときは、delete 設定でも印だけ
    assert.deepEqual(planImportReconcile([file(3, { exists: false })], dirs(), config, NOW), [
        { videoFileId: 3, action: { kind: 'mark', status: 'missing', at: NOW } },
    ]);
});

test('フォルダーに触れない (共有フォルダーの切断) 間は何も判断しない', () => {
    const files = [file(1, { exists: false }), file(2, { exists: false, importStatus: 'missing', importStatusAt: 1 })];
    assert.deepEqual(planImportReconcile(files, dirs({ accessible: false }), base({ onMissing: 'delete', missingGraceSec: 0 }), NOW), []);
});

test('一度に大半が無いときはフォルダーの切断とみなし、削除しない (印だけ)', () => {
    const config = base({ onMissing: 'delete', missingGraceSec: 0 });
    const files = [1, 2, 3, 4, 5].map(id => file(id, { exists: false, importStatus: 'missing', importStatusAt: 1 }));
    assert.deepEqual(planImportReconcile(files, dirs(), config, NOW), []);
    // 5 件中 4 件 (80%) でも切断扱い。3 件 (60%) なら削除する
    const mostly = [1, 2, 3, 4].map(id => file(id, { exists: false, importStatus: 'missing', importStatusAt: 1 })).concat(file(5));
    assert.equal(planImportReconcile(mostly, dirs(), config, NOW).length, 0);
    const some = [1, 2, 3].map(id => file(id, { exists: false, importStatus: 'missing', importStatusAt: 1 })).concat([file(4), file(5)]);
    assert.equal(planImportReconcile(some, dirs(), config, NOW).length, 3);
    // 件数が少ないとき (4 件以下) は割合で判断しない
    const few = [1, 2].map(id => file(id, { exists: false, importStatus: 'missing', importStatusAt: 1 }));
    assert.equal(planImportReconcile(few, dirs(), config, NOW).length, 2);
});

test('フォルダーを設定から外したとき: keep は「設定から外れた」の印、delete は猶予の後に削除', () => {
    const none = new Map();
    assert.deepEqual(planImportReconcile([file(1)], none, base(), NOW), [{ videoFileId: 1, action: { kind: 'mark', status: 'detached', at: NOW } }]);
    // すでに detached なら keep は何もしない
    assert.deepEqual(planImportReconcile([file(1, { importStatus: 'detached', importStatusAt: 1 })], none, base(), NOW), []);
    const config = base({ onDirRemoved: 'delete', missingGraceSec: 600 });
    assert.deepEqual(planImportReconcile([file(1)], none, config, NOW), [{ videoFileId: 1, action: { kind: 'mark', status: 'detached', at: NOW } }]);
    assert.deepEqual(planImportReconcile([file(1, { importStatus: 'detached', importStatusAt: NOW - 599_000 })], none, config, NOW), []);
    assert.deepEqual(planImportReconcile([file(1, { importStatus: 'detached', importStatusAt: NOW - 600_000 })], none, config, NOW), [
        { videoFileId: 1, action: { kind: 'delete', reason: 'dirRemoved' } },
    ]);
});

test('設定へ戻したフォルダーは、外れた印を外し、ファイルの有無に従う', () => {
    const detached = { importStatus: 'detached', importStatusAt: 1 };
    assert.deepEqual(planImportReconcile([file(1, detached)], dirs(), base(), NOW), [{ videoFileId: 1, action: { kind: 'clear' } }]);
    assert.deepEqual(planImportReconcile([file(2, { ...detached, exists: false })], dirs(), base(), NOW), [
        { videoFileId: 2, action: { kind: 'mark', status: 'missing', at: NOW } },
    ]);
});

test('フォルダーごとに独立して判断する', () => {
    const map = new Map([
        ['a', { configured: true, accessible: true }],
        ['b', { configured: true, accessible: false }],
    ]);
    const files = [file(1, { parentDirectoryName: 'a', exists: false }), file(2, { parentDirectoryName: 'b', exists: false })];
    assert.deepEqual(planImportReconcile(files, map, base(), NOW), [{ videoFileId: 1, action: { kind: 'mark', status: 'missing', at: NOW } }]);
});

const { validateImportDirs } = require('../../dist/model/recorded/import/ImportDirsValidator');

test('取り込みフォルダーの検証: 名前・パスの形式、重複、録画ディレクトリ名との衝突を拒否する', () => {
    assert.deepEqual(validateImportDirs([{ name: ' edcb ', path: ' /mnt/edcb ' }, { name: 'nas-2', path: '/mnt/nas' }], ['recorded']), [
        { name: 'edcb', path: '/mnt/edcb' },
        { name: 'nas-2', path: '/mnt/nas' },
    ]);
    assert.deepEqual(validateImportDirs([], []), []);
    assert.throws(() => validateImportDirs('x', []), /ImportDirsInvalid:importDirs must be an array/);
    assert.throws(() => validateImportDirs([null], []), /each entry must be an object/);
    assert.throws(() => validateImportDirs([{ name: '', path: '/a' }], []), /name must be/);
    assert.throws(() => validateImportDirs([{ name: 'あ', path: '/a' }], []), /name must be/);
    assert.throws(() => validateImportDirs([{ name: 'a b', path: '/a' }], []), /name must be/);
    assert.throws(() => validateImportDirs([{ name: 'tmp', path: '/a' }], []), /conflicts with a recorded directory/);
    assert.throws(() => validateImportDirs([{ name: 'recorded', path: '/a' }], ['recorded']), /conflicts with a recorded directory/);
    assert.throws(() => validateImportDirs([{ name: 'a', path: '/x' }, { name: 'a', path: '/y' }], []), /duplicated name/);
    assert.throws(() => validateImportDirs([{ name: 'a', path: '/x' }, { name: 'b', path: '/x/' }], []), /duplicated path/);
    assert.throws(() => validateImportDirs([{ name: 'a', path: 'relative/dir' }], []), /absolute path/);
    assert.throws(() => validateImportDirs([{ name: 'a', path: '' }], []), /absolute path/);
});
