'use strict';
const assert=require('node:assert/strict');
const test=require('node:test');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {stageDeletion,restoreDeletion,hasStagedSibling,parseStagedFile}=require('../../dist/model/operator/recorded/StagedFileDeletion');
function fixture(t){
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'epgs-stage-'));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    const original=path.join(dir,'record.ts'),staged=path.join(dir,'.record.ts.deleting-7-0');
    fs.writeFileSync(original,'original');
    return {dir,original,staged};
}
test('退避先の衝突は既存TSと退避原本を上書きしない',async t=>{
    const {original,staged}=fixture(t);
    fs.writeFileSync(staged,'old stage');
    await assert.rejects(stageDeletion(original,staged),{code:'EEXIST'});
    assert.equal(fs.readFileSync(original,'utf8'),'original');
    assert.equal(fs.readFileSync(staged,'utf8'),'old stage');
});
test('復元先の衝突では両方を保持し、元パス不存在時に退避を検知する',async t=>{
    const {original,staged}=fixture(t);
    const inode=fs.statSync(original).ino;
    assert.equal(await stageDeletion(original,staged),true);
    assert.equal(fs.statSync(staged).ino,inode);
    assert.equal(fs.existsSync(original),false);
    assert.equal(await hasStagedSibling(original),true);
    assert.deepEqual(parseStagedFile(staged),{original,recordedId:7});
    fs.writeFileSync(original,'new');
    await assert.rejects(restoreDeletion(staged,original),/DeletionRestoreCollision/);
    assert.equal(fs.readFileSync(original,'utf8'),'new');
    assert.equal(fs.readFileSync(staged,'utf8'),'original');
    fs.unlinkSync(original);
    await restoreDeletion(staged,original);
    assert.equal(fs.readFileSync(original,'utf8'),'original');
    assert.equal(fs.existsSync(staged),false);
});
test('シンボリックリンクは退避せず、ディレクトリ取得不能時は存在不明',async t=>{
    const {dir,original,staged}=fixture(t);
    const link=path.join(dir,'link');fs.symlinkSync(original,link);
    await assert.rejects(stageDeletion(link,staged),/DeletionSourceNotRegularFile/);
    assert.equal(fs.existsSync(staged),false);
    assert.equal(await hasStagedSibling(path.join(dir,'missing','file.ts')),true);
});
