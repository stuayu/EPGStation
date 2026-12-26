'use strict';
require('reflect-metadata');
const test=require('node:test');
const assert=require('node:assert/strict');
const Model=require('../../dist/model/operator/recording/DropCheckerModel').default;
const make=()=>new Model({getLogger:()=>({system:{info(){},error(){}}})});
test('詳細ログの上限を守り、PID別集計を制限しない',async()=>{
    const model=make(), lines=[];
    model.dest='test.log'; model.detailLimit=2;
    model.appendFile=async value=>lines.push(value);
    model.tsPacketAnalyzer={removeAllListeners(){},getResult:()=>({256:{error:3,drop:4,scrambling:5,packet:20}})};
    for(let i=0;i<8;i++)model.queueDetail('error '+i+'\n');
    await model.onFinish();
    assert.equal(lines[0],'error 0\nerror 1\n');
    assert.ok(lines.some(s=>s.includes('suppressed: 6')));
    assert.ok(lines.some(s=>s.includes('drop: 4, scrambling: 5')));
    assert.equal((await model.getResult())[256].drop,4);
});
test('ログ書込失敗で未処理rejectionを生じず、集計を返す',async()=>{
    const model=make();
    model.dest='test.log';
    model.appendFile=async()=>{throw Error('ENOSPC');};
    model.tsPacketAnalyzer={removeAllListeners(){},getResult:()=>({256:{error:128,drop:0,scrambling:0,packet:128}})};
    for(let i=0;i<128;i++)model.queueDetail('error\n');
    await model.logTail;
    assert.equal(model.logFailed,true);
    await model.onFinish();
    assert.equal((await model.getResult())[256].error,128);
});
test('結果取得の待機は完了時に自身のタイマーを解除する',async()=>{
    const model=make();
    model.dest='test.log';
    model.appendFile=async()=>{};
    model.tsPacketAnalyzer={removeAllListeners(){},getResult:()=>({})};
    const pending=model.getResult();
    await model.onFinish();
    assert.deepEqual(await pending,{});
    assert.equal(model.listener.listenerCount('finish_event'),0);
});
