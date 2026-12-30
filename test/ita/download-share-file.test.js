'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { mkdtemp, rm, mkdir, writeFile, symlink, rename } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const DownloadShareFile = require('../../dist/model/downloadShare/DownloadShareFile').default;
const DownloadShareManager = require('../../dist/model/downloadShare/DownloadShareManager').default;

async function fixture(t, ipc = {acquireRecordingFileReference:async()=>async()=>{}}) {
    const dir = await mkdtemp(path.join(tmpdir(), 'epg-share-file-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const root = path.join(dir, 'recorded');
    await mkdir(root);
    await writeFile(path.join(root, 'sample.ts'), 'fake-video');
    await writeFile(path.join(dir, 'outside.ts'), 'outside');
    const video = {
        id: 1,
        recordedId: 2,
        isExternalFile: false,
        importStatus: null,
        type: 'ts',
        parentDirectoryName: 'recorded',
        filePath: 'sample.ts',
    };
    const recorded = { id: 2, isRecording: false, startAt: 1700000000000 };
    const file = new DownloadShareFile(
        { findId: async id => (id === 1 ? video : null) },
        { findId: async id => (id === 2 ? recorded : null) },
        { getConfig: () => ({ recorded: [{ name: 'recorded', path: root }] }) },
        ipc,
    );
    return { dir, root, video, recorded, file };
}

test('発行時の録画ファイル情報と一致する場合に限り同じfdを取得できる', async t => {
    const f = await fixture(t);
    let created;
    const manager = new DownloadShareManager(
        {
            issue: async (input, now) => {
                created = input;
                assert.equal(now, 1000);
                return { id: 'id', token: 'token' };
            },
        },
        f.file,
    );
    const issued = await manager.issue({ videoFileId: 1 }, 3, 1000);
    assert.equal(issued.expiresAt, 86401000);
    assert.equal(created.limits.maxBytes, 50);
    assert.equal(created.createdBy, 3);
    assert.equal(created.limits.maxUniqueIps, 5);
    const opened = await manager.openSharedFile(created);
    assert.equal(opened.name, 'sample.ts');
    try {
        assert.equal((await opened.handle.readFile()).toString(), 'fake-video');
    } finally {
        await opened.close();
    }
    await rename(path.join(f.root, 'sample.ts'), path.join(f.root, 'old.ts'));
    await writeFile(path.join(f.root, 'sample.ts'), 'new!-video');
    assert.equal(await manager.openSharedFile(created), null);
    await assert.rejects(manager.issue({ videoFileId: 1, ttlSeconds: 0 }, 3, 1000), /InvalidDownloadShareLimits/);
});

test('未登録・外部登録・録画中・一時領域・範囲外パスを許可しない', async t => {
    const f = await fixture(t);
    assert.equal(await f.file.open(999), null);
    f.recorded.isRecording = true;
    assert.equal(await f.file.open(1), null);
    f.recorded.isRecording = false;
    f.video.isExternalFile = true;
    assert.equal(await f.file.open(1), null);
    f.video.isExternalFile = false;
    f.video.parentDirectoryName = 'tmp';
    assert.equal(await f.file.open(1), null);
    f.video.parentDirectoryName = 'recorded';
    f.video.filePath = '../outside.ts';
    assert.equal(await f.file.open(1), null);
    f.video.filePath = path.join(f.dir, 'outside.ts');
    assert.equal(await f.file.open(1), null);
    f.video.filePath = 'not-found.ts';
    assert.equal(await f.file.open(1), null);
});

test('録画ディレクトリの外を指すシンボリックリンクを拒否する', async t => {
    const f = await fixture(t);
    try {
        await symlink(path.join(f.dir, 'outside.ts'), path.join(f.root, 'link.ts'), 'file');
    } catch (err) {
        if (process.platform === 'win32' && err.code === 'EPERM') {
            t.skip('Windowsのsymlink作成権限なし');
            return;
        }
        throw err;
    }
    f.video.filePath = 'link.ts';
    assert.equal(await f.file.open(1), null);
});

test('download FD holds the same recording against mutation until real close; another recording remains available',async t=>{
    const {RecordingFileReferences}=require('../../dist/model/operator/storage/RecordingFileReferences');
    const refs=new RecordingFileReferences(),owner={},id=require('node:crypto').randomUUID();
    let releases=0,handle;
    const f=await fixture(t,{acquireRecordingFileReference:async video=>{
        assert.equal(video,1);assert.ok(await refs.acquireResolved(owner,id,async()=>2));
        return async()=>{assert.equal(handle.fd,-1);refs.release(owner,id);releases++;};
    }});
    const file=await f.file.open(1);assert.ok(file);handle=file.handle;
    assert.equal(refs.tryExclusive(2),null);
    const other=refs.tryExclusive(3);assert.ok(other);other();
    await Promise.all([file.close(),file.close()]);
    assert.equal(releases,1);assert.equal(refs.isBusy(),false);
});
test('unconfirmed file close must not release the recording hold or issue a second release',async t=>{
    let releases=0;
    const f=await fixture(t,{acquireRecordingFileReference:async()=>async()=>{releases++;}});
    const file=await f.file.open(1), original=file.handle.close.bind(file.handle);
    file.handle.close=async()=>{throw Error('fixture unconfirmed close');};
    try{await assert.rejects(file.close(),/unconfirmed/);await assert.rejects(file.close(),/unconfirmed/);assert.equal(releases,0);}
    finally{await original();}
});
