'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {
    assertNoUnbackedRestoreDependencies,
    validateBackupDocument,
    withRestoreTransaction,
    writeFileAtomically,
} = require('../../dist/DBRestoreUtil');

const minimalBackup = () => ({
    ruleItems: [],
    reserveItems: [],
    recordedItems: [],
    thumbnailItems: [],
    videoFileItems: [],
    dropLogFileItems: [],
    recordedHistoryItems: [],
    recordedTagItems: [],
});

test('復元開始前に必須配列、各行、ルール検索条件を検証する', () => {
    const backup = minimalBackup();
    assert.equal(validateBackupDocument(backup), backup);
    assert.throws(() => validateBackupDocument(null), /backup must be an object/);
    assert.throws(() => validateBackupDocument({ ...backup, reserveItems: null }), /reserveItems must be an array/);
    assert.throws(
        () => validateBackupDocument({ ...backup, reserveItems: [null] }),
        /reserveItems\[0\] must be an object/,
    );
    assert.throws(
        () => validateBackupDocument({ ...backup, ruleItems: [{ searchOption: null }] }),
        /ruleItems\[0\]\.searchOption must be an object/,
    );
});

test('旧形式のバックアップはシリーズ配列が無くても復元対象として受け付ける', () => {
    const oldBackup = minimalBackup();
    assert.equal(validateBackupDocument(oldBackup), oldBackup);
});

test('復元処理は共有 QueryRunner を使い、内部で transaction を確定しない', async () => {
    const calls = [];
    const runner = {
        manager: { marker: 'shared' },
        startTransaction: async () => calls.push('start'),
        commitTransaction: async () => calls.push('commit'),
        rollbackTransaction: async () => calls.push('rollback'),
        release: async () => calls.push('release'),
        isTransactionActive: true,
    };
    const operator = {
        getConnection: async () => {
            throw new Error('must use shared runner');
        },
    };
    const result = await withRestoreTransaction(operator, runner, async shared => {
        calls.push(shared.manager.marker);
        return 42;
    });

    assert.equal(result, 42);
    assert.deepEqual(calls, ['shared']);
});

test('単独の復元呼び出しは失敗時に transaction を rollback して runner を解放する', async () => {
    const calls = [];
    const runner = {
        manager: { marker: 'owned' },
        startTransaction: async () => calls.push('start'),
        commitTransaction: async () => calls.push('commit'),
        rollbackTransaction: async () => calls.push('rollback'),
        release: async () => calls.push('release'),
        isTransactionActive: true,
    };
    const operator = { getConnection: async () => ({ createQueryRunner: () => runner }) };

    await assert.rejects(
        withRestoreTransaction(operator, undefined, async () => {
            calls.push('apply');
            throw new Error('injected failure');
        }),
        /injected failure/,
    );
    assert.deepEqual(calls, ['start', 'apply', 'rollback', 'release']);
});

test('バックアップ出力は完成した内容で既存ファイルを置き換える', t => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'epg-db-backup-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const file = path.join(directory, 'backup.json');
    fs.writeFileSync(file, 'old-complete-backup');

    writeFileAtomically(file, '{"new":"complete"}');

    assert.equal(fs.readFileSync(file, 'utf8'), '{"new":"complete"}');
    assert.deepEqual(fs.readdirSync(directory), ['backup.json']);
});

test('rename に失敗したときは既存バックアップを維持し自分の一時ファイルだけを消す', t => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'epg-db-backup-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const targetDirectory = path.join(directory, 'backup.json');
    fs.mkdirSync(targetDirectory);
    fs.writeFileSync(path.join(targetDirectory, 'sentinel'), 'preserve');
    const targetContents = fs.readFileSync(path.join(targetDirectory, 'sentinel'), 'utf8');

    assert.throws(() => writeFileAtomically(targetDirectory, 'replacement'));

    assert.equal(fs.readFileSync(path.join(targetDirectory, 'sentinel'), 'utf8'), targetContents);
    assert.deepEqual(fs.readdirSync(directory), ['backup.json']);
});

test('バックアップ対象外の参照行がある復元先を特定して拒否する', () => {
    assert.doesNotThrow(() =>
        assertNoUnbackedRestoreDependencies([
            ['watch_history', 0],
            ['capture linked to recorded/videoFile', 0],
        ]),
    );
    assert.throws(
        () =>
            assertNoUnbackedRestoreDependencies([
                ['watch_history', 2],
                ['recording_session', 0],
            ]),
        /watch_history=2/,
    );
});

test('一時ファイル名が既に存在するときは他者の一時ファイルを削除しない', t => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'epg-db-backup-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const target = path.join(directory, 'backup.json');
    fs.writeFileSync(target, 'old-backup');
    const originalOpenSync = fs.openSync;
    let collisionFile;
    fs.openSync = (filePath, ...args) => {
        collisionFile = filePath;
        fs.writeFileSync(filePath, 'owned by another process');
        const error = new Error('already exists');
        error.code = 'EEXIST';
        throw error;
    };

    try {
        assert.throws(() => writeFileAtomically(target, 'replacement'), /already exists/);
    } finally {
        fs.openSync = originalOpenSync;
    }

    assert.equal(fs.readFileSync(target, 'utf8'), 'old-backup');
    assert.equal(fs.readFileSync(collisionFile, 'utf8'), 'owned by another process');
});
