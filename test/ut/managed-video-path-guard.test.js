'use strict';
const assert=require('node:assert/strict');
const test=require('node:test');
const path=require('node:path');
const {assertUnsharedManagedPath,managedVideoPathKey}=require('../../dist/model/operator/storage/ManagedVideoPathGuard');
test('同じpathは保存先名・相対表記が違っても共有と判定し、自分自身は除外する',()=>{
    const root=path.resolve('recordings');
    const file=path.join(root,'test.ts');
    const rows=[{id:1,parentDirectoryName:'A',filePath:'test.ts'},{id:2,parentDirectoryName:'B',filePath:'x/../test.ts'}];
    const util={getFullFilePathFromVideoFile:r=>path.join(root,r.filePath)};
    assert.throws(()=>assertUnsharedManagedPath(rows,util,file,1),/RecordingFileSharedPath/);
    assert.doesNotThrow(()=>assertUnsharedManagedPath(rows.slice(0,1),util,file,1));
    assert.doesNotThrow(()=>assertUnsharedManagedPath(rows,util,path.join(root,'other.ts')));
    assert.equal(managedVideoPathKey(root+'/./test.ts'),managedVideoPathKey(file));
});

const fs = require('node:fs');
const os = require('node:os');
const { assertUnsharedPhysicalPath } = require('../../dist/model/operator/storage/ManagedVideoPathGuard');

const library = t => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'epgs-identity-')));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    for (const dir of ['a', 'b']) fs.mkdirSync(path.join(root, dir));
    const target = path.join(root, 'a', 'target.ts');
    fs.writeFileSync(target, 'ts');
    const util = { getFullFilePathFromVideoFile: row => path.join(root, row.filePath) };
    const check = (filePaths, ownId) =>
        assertUnsharedPhysicalPath(
            filePaths.map((filePath, i) => ({ id: i + 1, filePath })),
            util,
            target,
            ownId,
        );
    return { root, target, check };
};

test('別名のフォルダーやシンボリックリンク越しに同じ実体を指す行は共有と判定する', async t => {
    const { root, target, check } = library(t);
    fs.symlinkSync(path.join(root, 'a'), path.join(root, 'alias'), 'junction');
    await assert.rejects(check(['alias/target.ts']), /RecordingFileSharedPath/);
    if (process.platform !== 'win32') {
        fs.symlinkSync(target, path.join(root, 'b', 'link.ts'));
        await assert.rejects(check(['b/link.ts']), /RecordingFileSharedPath/);
    }
});

test('別の実体、同名の別フォルダー、実ファイルの無い行は共有と判定しない', async t => {
    const { root, check } = library(t);
    fs.writeFileSync(path.join(root, 'a', 'other.ts'), 'other');
    fs.writeFileSync(path.join(root, 'b', 'target.ts'), 'copy');
    await check(['a/other.ts', 'b/target.ts', 'a/missing.ts', 'gone/target.ts']);
    await check(['a/target.ts'], 1);
});

test('登録済みの行が多くても、通常のファイルは行ごとに stat しない', async t => {
    const { root, check } = library(t);
    const rows = [];
    for (let i = 0; i < 500; i++) {
        fs.writeFileSync(path.join(root, 'b', `${i}.ts`), '');
        rows.push(`b/${i}.ts`);
    }
    const promises = require('node:fs/promises');
    const stat = t.mock.method(promises, 'stat');
    const realpath = t.mock.method(promises, 'realpath');
    await check(rows);
    assert.ok(stat.mock.callCount() <= 4, `stat ${stat.mock.callCount()}`);
    assert.ok(realpath.mock.callCount() <= 4, `realpath ${realpath.mock.callCount()}`);
});
