'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { PassThrough, Writable } = require('node:stream');
const { transferRecordingFile } = require('../../dist/model/operator/recording/RecordingFileTransfer');
const Sink = require('../../dist/model/operator/recording/RecordingSink').default;
async function files(t) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(),'epg-recording-safety-'));
    t.after(()=>fs.rm(dir,{recursive:true,force:true}));
    const src=path.join(dir,'source.ts'),dst=path.join(dir,'destination.ts');
    await fs.writeFile(src,'original data');
    return {src,dst};
}
test('DB確定前は原本が存在し、成功後だけ元ファイルを削除する',async t=>{
    const {src,dst}=await files(t);
    await transferRecordingFile(src,dst,async()=>{
        assert.equal(await fs.readFile(src,'utf8'),'original data');
        assert.equal(await fs.readFile(dst,'utf8'),'original data');
    });
    await assert.rejects(fs.access(src),{code:'ENOENT'});
    assert.equal(await fs.readFile(dst,'utf8'),'original data');
});
test('DB更新失敗時は元と新ファイルの両方を残す',async t=>{
    const {src,dst}=await files(t);
    await assert.rejects(transferRecordingFile(src,dst,async()=>{throw Error('DB unavailable');}),/DB unavailable/);
    assert.equal(await fs.readFile(src,'utf8'),'original data');
    assert.equal(await fs.readFile(dst,'utf8'),'original data');
});
test('移動先が既に存在する場合は上書きせずDB変更もしない',async t=>{
    const {src,dst}=await files(t);
    await fs.writeFile(dst,'other recording');
    await assert.rejects(transferRecordingFile(src,dst,async()=>assert.fail('must not commit')),{code:'EEXIST'});
    assert.equal(await fs.readFile(src,'utf8'),'original data');
    assert.equal(await fs.readFile(dst,'utf8'),'other recording');
});
test('別filesystemへのコピー経路でもDB障害で原本を失わない',async t=>{
    const {src,dst}=await files(t);
    t.mock.method(fs,'link',async()=>{throw Object.assign(Error('cross device'),{code:'EXDEV'});});
    await assert.rejects(transferRecordingFile(src,dst,async()=>{throw Error('DB failed');}),/DB failed/);
    assert.equal(await fs.readFile(src,'utf8'),'original data');
    assert.equal(await fs.readFile(dst,'utf8'),'original data');
});
test('コピー失敗時は原本を保持してDB変更しない',async t=>{
    const {src,dst}=await files(t);
    t.mock.method(fs,'link',async()=>{throw Object.assign(Error('cross device'),{code:'EXDEV'});});
    t.mock.method(fs,'copyFile',async()=>{throw Object.assign(Error('disk full'),{code:'ENOSPC'});});
    await assert.rejects(transferRecordingFile(src,dst,async()=>assert.fail('must not commit')),{code:'ENOSPC'});
    assert.equal(await fs.readFile(src,'utf8'),'original data');
});
test('commit中に原本が変更された場合は削除しない',async t=>{
    const {src,dst}=await files(t);
    await assert.rejects(transferRecordingFile(src,dst,async()=>fs.appendFile(src,'changed')),/ChangedAfterCommit/);
    assert.equal(await fs.readFile(src,'utf8'),'original datachanged');
});
test('finish以前のENOSPCを保持し正常終了扱いにしない',async()=>{
    const error=Object.assign(Error('full'),{code:'ENOSPC'});
    const dest=new Writable({write(_chunk,_enc,done){done(error);}});
    const sink=new Sink(dest,new PassThrough());
    sink.write(Buffer.alloc(188));
    await new Promise(r=>dest.once('close',r));
    await assert.rejects(sink.finish(),e=>e===error);
    await assert.rejects(sink.finish(),e=>e===error);
    assert.throws(()=>sink.write(Buffer.alloc(188)),e=>e===error);
});
test('finish前のcloseは成功にしない',async()=>{
    const dest=new PassThrough();
    const sink=new Sink(dest,new PassThrough());
    dest.destroy();
    await assert.rejects(sink.finish(),/PrematureClose/);
});
test('finish待ち中のEIOは即時に通知される',async()=>{
    const error=Object.assign(Error('NAS unavailable'),{code:'EIO'});
    const dest=new Writable({write(_chunk,_enc,done){setImmediate(()=>done(error));}});
    const sink=new Sink(dest,new PassThrough());
    sink.write(Buffer.alloc(188));
    await assert.rejects(sink.finish(1000),e=>e===error);
});
test('finish待ちが期限超過した場合は再試行しても成功に変えない',async()=>{
    const dest=new Writable({write(){}});
    const sink=new Sink(dest,new PassThrough());
    sink.write(Buffer.alloc(188));
    await assert.rejects(sink.finish(5),/FinishTimeout/);
    await assert.rejects(sink.finish(),/FinishTimeout/);
    dest.destroy();
});

test('real WriteStream finish waits for delayed filesystem close',async t=>{
    const native=require('node:fs');
    const {dst}=await files(t);
    let releaseClose;
    const dest=native.createWriteStream(dst,{flags:'wx',fs:{
        open:native.open,write:native.write,writev:native.writev,
        close(fd,callback){releaseClose=()=>native.close(fd,callback);}
    }});
    const sink=new Sink(dest,new PassThrough());
    sink.write(Buffer.alloc(188,0x47));
    let settled=false;
    const done=sink.finish(2000).then(()=>{settled=true;});
    await new Promise(r=>dest.once('finish',r));
    await new Promise(r=>setImmediate(r));
    assert.equal(settled,false);assert.equal(dest.closed,false);
    releaseClose();
    await done;
    assert.equal(dest.closed,true);
    assert.equal((await fs.stat(dst)).size,188);
});
test('filesystem close error after finish prevents successful publication',async t=>{
    const native=require('node:fs');
    const {dst}=await files(t);
    const error=Object.assign(Error('close failed'),{code:'EIO'});
    const dest=native.createWriteStream(dst,{flags:'wx',fs:{
        open:native.open,write:native.write,writev:native.writev,
        close(fd,callback){native.close(fd,err=>setImmediate(()=>callback(err??error)));}
    }});
    const sink=new Sink(dest,new PassThrough());
    sink.write(Buffer.alloc(188,0x47));
    await assert.rejects(sink.finish(),e=>e===error);
    assert.equal(dest.writableFinished,true);
    assert.equal((await fs.stat(dst)).size,188);
});
test('real FileHandle stream flush and close complete before finish resolves',async t=>{
    const {dst}=await files(t);
    const handle=await fs.open(dst,'wx');
    const dest=handle.createWriteStream({flush:true});
    const sink=new Sink(dest,new PassThrough());
    sink.write(Buffer.alloc(188,0x47));
    await sink.finish();
    assert.equal(dest.closed,true);
    assert.equal((await fs.stat(dst)).size,188);
});
