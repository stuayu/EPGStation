'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const {
    recordingCommandIdentityEnv,
    resolveRecordingFinishCommand,
} = require('../../dist/model/operator/externalCommand/ExternalCommandManageModel');

test('録画系外部コマンドの予約 ID とルール ID は常に文字列で渡す', () => {
    assert.deepEqual(recordingCommandIdentityEnv(12, 34), { RESERVEID: '12', RULEID: '34' });
    assert.deepEqual(recordingCommandIdentityEnv(null, null), { RESERVEID: '', RULEID: '' });
});

test('録画終了コマンドは登録名で選び、未登録・null は既定へ戻す', () => {
    const commands = [
        { name: 'archive', cmd: 'archive.cmd' },
        { name: 'notify', cmd: 'notify.cmd' },
    ];
    assert.deepEqual(resolveRecordingFinishCommand('notify', commands, 'default.cmd'), {
        command: 'notify.cmd',
        isUnknownName: false,
    });
    assert.deepEqual(resolveRecordingFinishCommand('removed', commands, 'default.cmd'), {
        command: 'default.cmd',
        isUnknownName: true,
    });
    assert.deepEqual(resolveRecordingFinishCommand(null, commands, 'default.cmd'), {
        command: 'default.cmd',
        isUnknownName: false,
    });
});

test('command holds reference until actual child close and releases on spawn error',async()=>{
    const Model=require('../../dist/model/operator/externalCommand/ExternalCommandManageModel').default;
    const {recordingFileReferences}=require('../../dist/model/operator/storage/RecordingFileReferences');
    const m=Object.create(Model.prototype);
    m.config={recording:{externalCommandTimeoutSec:10}};
    m.log={system:{info(){},warn(){},error(){}}};
    m.channelDB={findId:async()=>null};
    const record={id:99,channelId:1,videoFiles:[]};
    const run=m.createRecordedCmd(`${JSON.stringify(process.execPath)} -e "setTimeout(()=>{},100)"`,record);
    assert.equal(recordingFileReferences.tryExclusive(99),null);
    await run;
    const release=recordingFileReferences.tryExclusive(99);assert.ok(release);release();
    await assert.rejects(m.createRecordedCmd('/nonexistent-epg-command-12345',record));
    const after=recordingFileReferences.tryExclusive(99);assert.ok(after);after();
});

test('queued external command holds reference before execution and releases on completion',async()=>{
    const Model=require('../../dist/model/operator/externalCommand/ExternalCommandManageModel').default;
    const {recordingFileReferences}=require('../../dist/model/operator/storage/RecordingFileReferences');
    const Queue=require('../../dist/model/PromiseQueue').default;
    const m=Object.create(Model.prototype);
    m.queue=new Queue();m.log={system:{error(){}}};
    let unblock,ran=false;
    const blocker=m.queue.add(()=>new Promise(r=>{unblock=r;}));
    m.enqueueReferenced(100,async()=>{ran=true;});
    assert.equal(recordingFileReferences.tryExclusive(100),null);
    await new Promise(r=>setImmediate(r));assert.equal(ran,false);
    unblock();await blocker;await new Promise(r=>setImmediate(r));
    assert.equal(ran,true);
    const release=recordingFileReferences.tryExclusive(100);assert.ok(release);release();
});
