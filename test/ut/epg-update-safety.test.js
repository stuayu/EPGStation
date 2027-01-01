'use strict';
require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const Manage = require('../../dist/model/epgUpdater/EPGUpdateManageModel').default;
const Updater = require('../../dist/model/epgUpdater/EPGUpdater').default;
const { EPGUpdateEvent: E } = require('../../dist/model/epgUpdater/IEPGUpdateManageModel');
const { withEpgReadDeadline } = require('../../dist/model/epgUpdater/EPGReadDeadline');
const { resolveEpgPollingConfig } = require('../../dist/model/epgUpdater/EPGPollingConfig');
const Decoder = require('../../dist/model/epgUpdater/MirakurunEventDecoder').default;
const logger = { getLogger: () => ({ system: {info(){},warn(){},error(){},debug(){}} }) };
const service = (sid) => ({id:100000+sid,networkId:1,serviceId:sid,name:'局'+sid,type:1,channel:{type:'GR',channel:String(sid)}});
const program = (sid,eid=1) => ({id:(100000+sid)*100000+eid,networkId:1,serviceId:sid,eventId:eid,name:'番組',startAt:Date.now(),duration:60000});
const config = {getConfig:()=>({mirakurunPath:'http://localhost:40772',epgPolling:{},tunerServerType:'mirakurun'})};
// 再試行抑制・無音時 polling・周期の期限は未指定では無効なので、指定した環境で検証する
const limited = {getConfig:()=>({...config.getConfig(),epgPolling:{fullRefreshRetrySec:60,silentStreamPollingSec:300,cycleBudgetMs:30000}})};
function make(client, db = {}, cfg = config) {
    const writes=[];
    const model=new Manage(logger,cfg,{getClient:()=>client},{
        insert:async()=>{},deleteInvalidChannels:async()=>0,findAll:async()=>[service(1),service(2)],
        update:async()=>{},
    },{
        findBroadcasting:async()=>[],
        insert:async(...args)=>writes.push(args),update:async(...args)=>writes.push(args),...db,
    });
    return {model,writes};
}

test('読み取り期限後の遅延応答と同期throwを安全に処理する',async()=>{
    let finish;
    await assert.rejects(withEpgReadDeadline(()=>new Promise(r=>{finish=r;}),5,'test'),/EPGReadTimeout/);
    finish(1);
    const err=new Error('original');
    await assert.rejects(withEpgReadDeadline(()=>{throw err;},10,'test'),e=>e===err);
});
test('空・不正な全件取得は既存データを書き換えない',async()=>{
    for(const result of [[],[null],[{...program(1),name:null}],[program(3)],{}]){
        const {model,writes}=make({getServices:async()=>[service(1),service(2)],getPrograms:async()=>result});
        await assert.rejects(model.updateAll(),/EPG program snapshot/);
        assert.equal(writes.length,0);
    }
});
test('部分取得では取得できた放送局だけを置換対象にする',async()=>{
    const {model,writes}=make({getServices:async()=>[service(1),service(2)],getPrograms:async()=>[program(1)]});
    await model.updateAll();
    assert.deepEqual(writes[0][3].replaceChannelIds,[100001]);
});
test('DBのcommit待機中に全件更新が完了したことにしない',async()=>{
    let finish, completed=false;
    const {model}=make({getServices:async()=>[service(1)],getPrograms:async()=>[program(1)]},{
        insert:()=>new Promise(r=>{finish=r;}),
    });
    const pending=model.updateAll().then(()=>{completed=true;});
    await new Promise(r=>setImmediate(r));
    assert.equal(completed,false);
    finish();await pending;assert.equal(completed,true);
});
test('pollingで1局失敗しても正常局は更新、応答に紛れた他局は採用しない',async()=>{
    const {model,writes}=make({getServices:async()=>[service(1),service(2)],getPrograms:async q=>{
        if(q.serviceId===1) throw Error('offline');
        return [program(1),program(2)];
    }});
    await model.updateProgramsByChannels([100001,100002]);
    assert.deepEqual(writes[0][1].insert.map(p=>p.serviceId),[2]);
});
test('JSONイベントをUTF8の全バイト境界で分割しても復元できる',()=>{
    const events=[{resource:'program',type:'update',data:{name:'日本語}\\\"',nested:[{value:1}]}},{resource:'service',type:'create',data:{id:2}}];
    const input=Buffer.from('[\n'+events.map(e=>JSON.stringify(e,null,2)).join('\n,\n')+'\n]');
    const decoder=new Decoder();
    const actual=[];
    for(const byte of input) actual.push(...decoder.push(Buffer.from([byte])));
    assert.deepEqual(actual,events);
});
test('イベントデコーダは不正区切りと未完の巨大オブジェクトを拒否する',()=>{
    assert.throws(()=>new Decoder().push(Buffer.from('[{} {}]')),/ExpectedObject/);
    assert.throws(()=>new Decoder(12).push(Buffer.from('[{"x":"'+ 'a'.repeat(30))),/BufferLimit/);
});
test('接続失敗では元のエラーを保持して無イベント通知する',async()=>{
    const error=Error('backend offline');
    const {model}=make({getEventsStream:async()=>{throw error;}});
    let noEvent=0;model.on(E.STREAM_NO_EVENT,()=>noEvent++);
    await assert.rejects(model.start(),e=>e===error);assert.equal(noEvent,1);
});
test('有効イベントの受信前に接続が切れた場合の通知は一度だけ',async()=>{
    const stream=new PassThrough();
    const {model}=make({getEventsStream:async()=>stream});
    let silent=0,aborted=0;
    model.on(E.STREAM_NO_EVENT,()=>silent++);
    model.on(E.STREAM_ABORTED,()=>aborted++);
    const pending=model.start();
    await new Promise(r=>setImmediate(r));stream.destroy();
    await assert.rejects(pending,/ClosedEventStream/);
    assert.equal(silent,1);assert.equal(aborted,1);
});
test('接続成功だけではpollingを解除せず、有効イベントで復帰する',async()=>{
    const manager=new EventEmitter();manager.updateAll=async()=>{};
    const updater=new Updater(logger,config,manager,{});
    manager.emit(E.STREAM_NO_EVENT);manager.emit(E.STREAM_STARTED);
    manager.emit(E.STREAM_NO_EVENT);manager.emit(E.STREAM_STARTED);
    await new Promise(r=>setImmediate(r));
    assert.equal(updater.fallbackState.polling,true);
    manager.emit(E.STREAM_EVENT_RECEIVED);
    assert.equal(updater.fallbackState.polling,false);
});
test('古い接続の全件更新が完了しても切断状態を書き戻さない',async()=>{
    const manager=new EventEmitter();let finish;manager.updateAll=()=>new Promise(r=>{finish=r;});
    const updater=new Updater(logger,config,manager,{});
    manager.emit(E.STREAM_STARTED);await new Promise(r=>setImmediate(r));
    manager.emit(E.STREAM_ABORTED);finish();await new Promise(r=>setImmediate(r));
    assert.equal(updater.isEventStreamAlive,false);assert.equal(updater.reconcilePending,true);
});
test('全件更新失敗後の再試行を抑制し、成功時だけ鮮度を更新する',async()=>{
    const manager=new EventEmitter();let calls=0;
    manager.updateAll=async()=>{calls++;if(calls===1)throw Error('offline');};
    const updater=new Updater(logger,limited,manager,{});
    await assert.rejects(updater.tryFullUpdate(),/offline/);
    assert.equal(updater.lastFullUpdatedTime,0);
    assert.equal(await updater.tryFullUpdate(),false);assert.equal(calls,1);
    updater.lastFullAttemptAt-=60000;
    assert.equal(await updater.tryFullUpdate(),true);assert.ok(updater.lastFullUpdatedTime>0);
});
test('pollingの不正範囲・型を既定に戻す',()=>{
    assert.deepEqual(resolveEpgPollingConfig({epgPolling:{intervalSec:0,maxChannels:-1,requestTimeoutMs:NaN,fullRefreshRetrySec:'2'}}),resolveEpgPollingConfig({}));
});

test('定期全件取得窓をJST・日跨ぎ・曜日で判定する',()=>{
    const {isPeriodicRefreshWindowOpen}=require('../../dist/model/epgUpdater/EPGPollingConfig');
    const window=resolveEpgPollingConfig({epgPolling:{periodicRefreshStartHour:22,periodicRefreshEndHour:3,periodicRefreshWeekdays:[1]}});
    const check=(iso)=>isPeriodicRefreshWindowOpen(Date.parse(iso),window);
    assert.equal(check('2026-12-14T21:59:59+09:00'),false);
    assert.equal(check('2026-12-14T22:00:00+09:00'),true);
    assert.equal(check('2026-12-15T02:59:59+09:00'),true);
    assert.equal(check('2026-12-15T03:00:00+09:00'),false);
    assert.equal(check('2026-12-15T22:00:00+09:00'),false);
    const disabled=resolveEpgPollingConfig({epgPolling:{periodicRefreshWeekdays:[]}});
    assert.equal(isPeriodicRefreshWindowOpen(Date.now(),disabled),false);
    assert.equal(isPeriodicRefreshWindowOpen(Date.now(),resolveEpgPollingConfig({})),true);
});
test('録画中と直前の定期全件取得を延期し、除外予約を無視する',async()=>{
    const manager=new EventEmitter();
    const now=Date.now();
    let reserves=[];
    const cfg={getConfig:()=>({epgPolling:{periodicQuietBeforeRecordingSec:60}})};
    const db={findLists:async options=>{assert.deepEqual(options,{startAt:now,endAt:now+60000});return reserves;}};
    const updater=new Updater(logger,cfg,manager,{},undefined,db);
    assert.equal(await updater.canRunPeriodicFullRefresh(now),true);
    reserves=[{startAt:now+1000,endAt:now+120000}];
    assert.equal(await updater.canRunPeriodicFullRefresh(now),false);
    reserves=[{startAt:now-1000,endAt:now+120000}];
    assert.equal(await updater.canRunPeriodicFullRefresh(now),false);
    reserves[0].isSkip=true;
    assert.equal(await updater.canRunPeriodicFullRefresh(now),true);
    db.findLists=async()=>{throw Error('DB offline');};
    assert.equal(await updater.canRunPeriodicFullRefresh(now),false);
});
test('mirakc部分失敗では正常局だけを保存し失敗局と処理中の新着イベントを保持する',async t=>{
    const {model,writes}=make({getServices:async()=>[service(1),service(2)]});
    model.updatedOnAirServiceIds={100001:true,100002:true};
    t.mock.method(global,'fetch',async url=>{
        if(String(url).includes('/100001/')) return {ok:false,status:503};
        model.updatedOnAirServiceIds[100002]=true;
        return {ok:true,json:async()=>[program(2)]};
    });
    await model.saveOnAirServices();
    assert.equal(writes.length,1);
    assert.deepEqual(writes[0][3].replaceChannelIds,[100002]);
    assert.deepEqual(model.updatedOnAirServiceIds,{100001:true,100002:true});
});

test('接続したまま無イベントが続く場合もpollingし、有効イベントで解除する',()=>{
    const manager=new EventEmitter();
    const updater=new Updater(logger,limited,manager,{});
    const now=Date.now();
    updater.isEventStreamAlive=true;updater.lastReceivedEventAt=now-299999;
    updater.checkSilentStream(now);assert.equal(updater.fallbackState.polling,false);
    updater.checkSilentStream(now+1);assert.equal(updater.fallbackState.polling,true);
    manager.emit(E.STREAM_EVENT_RECEIVED);assert.equal(updater.fallbackState.polling,false);
});
test('サービス単位の総取得期限に達したら残り局を取得しない',async t=>{
    let now=Date.now();t.mock.method(Date,'now',()=>now);
    const calls=[];
    const {model,writes}=make({getServices:async()=>[service(1),service(2)],getPrograms:async q=>{
        calls.push(q.serviceId);now+=30001;return [program(q.serviceId)];
    }},{},limited);
    await model.updateProgramsByChannels([100001,100002]);
    assert.deepEqual(calls,[1]);assert.equal(writes.length,1);
});

test('polling respects requested priority order and deduplicates channel IDs',async()=>{
    const seen=[];
    const {model}=make({getServices:async()=>[service(1),service(2)],getPrograms:async q=>{
        seen.push(q.serviceId);return [program(q.serviceId)];
    }});
    await model.updateProgramsByChannels([100002,100002,999,100001]);
    assert.deepEqual(seen,[2,1]);
});

test('全件更新の待ち時間は連続失敗で倍になり30分で頭打ちになる',()=>{
    const {fullUpdateRetryDelayMs}=require('../../dist/model/epgUpdater/FullUpdateDecision');
    for(const [failures,configured,expected] of [
        [0,0,0],[1,0,60000],[2,0,120000],[6,0,1800000],[50,0,1800000],[1,300000,300000],
    ]) assert.equal(fullUpdateRetryDelayMs(failures,configured),expected,`${failures},${configured}`);
});
test('再試行間隔が未指定でも連続失敗では待ち時間を延ばし、成功で戻す',async()=>{
    const manager=new EventEmitter();let calls=0,fail=true;
    manager.updateAll=async()=>{calls++;if(fail)throw Error('offline');};
    const updater=new Updater(logger,config,manager,{});
    await assert.rejects(updater.tryFullUpdate(),/offline/);
    assert.equal(await updater.tryFullUpdate(),false);assert.equal(calls,1);
    updater.lastFullAttemptAt-=60000;
    await assert.rejects(updater.tryFullUpdate(),/offline/);assert.equal(calls,2);
    updater.lastFullAttemptAt-=60000;
    assert.equal(await updater.tryFullUpdate(),false);assert.equal(calls,2);
    updater.lastFullAttemptAt-=60000;
    fail=false;
    assert.equal(await updater.tryFullUpdate(),true);assert.equal(calls,3);
    fail=true;
    await assert.rejects(updater.tryFullUpdate(),/offline/);
    updater.lastFullAttemptAt-=60000;
    await assert.rejects(updater.tryFullUpdate(),/offline/);assert.equal(calls,5);
});
