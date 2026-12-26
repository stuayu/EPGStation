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
