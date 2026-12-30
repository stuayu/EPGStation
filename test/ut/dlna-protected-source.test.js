'use strict';
const assert = require('node:assert/strict');
const {test} = require('node:test');
const Boundary = require('../../dist/model/dlna/protected/ProtectedSourceBoundary').default;

const TEST_PROFILE = {
    receiverRef:'Synthetic_Receiver',
    deviceSessions:{async acquire(target){return {
        target,expiresAtMs:10000,invalidation:new AbortController().signal,isCurrent:()=>true,release:()=>{},
    };}},
    profiles:{
        deviceAuthentication:{mode:'individual',profileRef:'Fixture_Device'},
        protectedOutput:{mode:'individual',profileRef:'Fixture_Output'},
    },
    sourceBinding:{productRef:'Synthetic_Product',instanceRef:'Synthetic_Instance'},
    profileAuthority:{async authorizeSourceProfile(binding){
        return {...binding,capability:'authorized-source',usage:'individual-only',expiresAtMs:10000};
    }},
    clock:()=>1,
};
const entry=Object.freeze({recordedId:42,title:'合成テスト',protection:'protected',publication:'allowed',sourceAssetId:'Synthetic-Recording_42'});
const accepted=stop=>({status:'accepted',handle:{stop}});
function setup(overrides={}) {
    const calls=[];
    const catalog={
        async listRecordings(limit){calls.push(['list',limit]); return 'entries' in overrides ? overrides.entries : [entry];},
        async getRecording(id){calls.push(['catalog',id]); return 'entry' in overrides ? overrides.entry : entry;},
    };
    const provider={
        async getReadiness(){calls.push(['readiness']); if(overrides.readyError) throw Error('unreturned wiring information'); return 'readiness' in overrides ? overrides.readiness : 'ready';},
        async beginWithVerifiedDeviceSession(assetId){
            calls.push(['admit',assetId]);
            if(overrides.beginError) throw Error('unreturned provider information');
            return 'begin' in overrides ? overrides.begin : accepted(async()=>{calls.push(['stop']); return 'stopped';});
        },
    };
    return {calls,catalog,provider};
}

test('既定OFF: true以外は一覧・開始・停止とも何も呼ばない',async()=>{
    const {calls,catalog,provider}=setup();
    for(const enabled of [undefined,false,1,'true','1',null]){
        const boundary=new Boundary({...TEST_PROFILE,enabled,catalog,provider});
        assert.deepEqual(await boundary.listRecordings(),{status:'disabled'});
        assert.deepEqual(await boundary.startRecording(42),{status:'disabled'});
        assert.equal(await boundary.stopSession(1),'disabled');
    }
    assert.deepEqual(calls,[]);
});
test('認証提供元・カタログ未接続時は動画の一覧すら返さない',async()=>{
    const {calls,catalog,provider}=setup();
    for(const connections of [{},{catalog},{provider}]){
        const boundary=new Boundary({...TEST_PROFILE,enabled:true,...connections});
        assert.deepEqual(await boundary.listRecordings(),{status:'not-configured'});
        assert.deepEqual(await boundary.startRecording(42),{status:'not-configured'});
        assert.equal(await boundary.stopSession(1),'not-configured');
    }
    assert.deepEqual(calls,[]);
});
test('認可済み録画だけの一覧。メディア参照は表示しない。件数を制限',async()=>{
    const entries=[entry,{...entry,title:'duplicate'},{...entry,recordedId:3,publication:'unknown'},
        {...entry,recordedId:5,protection:'unprotected'},{...entry,recordedId:4,sourceAssetId:'file://abc'},
        {...entry,recordedId:0},{...entry,recordedId:7,title:null},null,
        ...Array.from({length:111},(_,i)=>({...entry,recordedId:100+i,title:'a'.repeat(600)}))];
    const setupResult=setup({entries});
    const gate=new Boundary({...TEST_PROFILE,enabled:true,...setupResult});
    const list=await gate.listRecordings();
    assert.equal(list.status,'ok');
    assert.deepEqual(list.items[0],{recordedId:42,title:'合成テスト'});
    assert.equal(list.items.length,93);
    assert.ok(list.items.every(row=>Object.keys(row).length===2));
    assert.equal(list.items.at(-1).title.length,512);
    assert.deepEqual(setupResult.calls,[['readiness'],['list',100]]);
});
test('閲覧・送出とも認証提供元の準備ができていないと拒否する',async()=>{
    for(const options of [{readiness:'unavailable'},{readiness:true},{readyError:true}]){
        const setupResult=setup(options);
        const gate=new Boundary({...TEST_PROFILE,enabled:true,...setupResult});
        assert.deepEqual(await gate.listRecordings(),{status:'provider-unavailable'});
        assert.deepEqual(await gate.startRecording(42),{status:'provider-unavailable'});
        assert.deepEqual(setupResult.calls,[['readiness'],['catalog',42],['readiness']]);
    }
});
test('別録画・未分類/未許可・平文・任意URLとパスを提供元へ渡さない',async()=>{
    for(const unauthorized of [null,{...entry,recordedId:19},{...entry,protection:'unknown'},{...entry,protection:'unprotected'},
        {...entry,publication:'denied'},{...entry,publication:'unknown'},
        ...['../test.ts','C:\\sample\\test.ts','http://example.invalid/input',' a','a\n','a?test=1','a/b','',null,7,'a'.repeat(129)]
            .map(sourceAssetId=>({...entry,sourceAssetId}))]){
        const setupResult=setup({entry:unauthorized});
        const gate=new Boundary({...TEST_PROFILE,enabled:true,...setupResult});
        assert.deepEqual(await gate.startRecording(42),{status:'not-eligible'});
        assert.deepEqual(setupResult.calls,[['catalog',42]]);
    }
});
test('不正IDとカタログ障害で送出を要求せず、例外本文を返さない',async()=>{
    const {calls,catalog,provider}=setup();
    const gate=new Boundary({...TEST_PROFILE,enabled:true,catalog,provider});
    for(const invalid of [0,-1,1.3,NaN,Infinity,Number.MAX_SAFE_INTEGER+1,'42',null]){
        assert.deepEqual(await gate.startRecording(invalid),{status:'invalid-recording'});
    }
    assert.deepEqual(calls,[]);
    const corrupt=new Boundary({...TEST_PROFILE,enabled:true,provider,catalog:{
        async listRecordings(){throw Error('unreturned private details');},
        async getRecording(){throw Error('unreturned private details');},
    }});
    assert.deepEqual(await corrupt.listRecordings(),{status:'catalog-unavailable'});
    assert.deepEqual(await corrupt.startRecording(42),{status:'catalog-unavailable'});
    assert.deepEqual(calls,[['readiness']]);
});
test('仮セッション開始・同時開始を拒否・終了・ハンドルの再利用なし',async()=>{
    const setupResult=setup();
    const gate=new Boundary({...TEST_PROFILE,enabled:true,...setupResult});
    const opening=gate.startRecording(42);
    assert.deepEqual(await gate.startRecording(42),{status:'busy'});
    const opened=await opening;
    assert.deepEqual(opened,{status:'accepted',sessionId:1});
    assert.deepEqual(await gate.startRecording(42),{status:'busy'});
    assert.equal(await gate.stopSession(77),'no-such-session');
    assert.equal(await gate.stopSession(opened.sessionId),'stopped');
    assert.equal(await gate.stopSession(opened.sessionId),'no-such-session');
    assert.deepEqual(await gate.startRecording(42),{status:'accepted',sessionId:2});
    assert.equal(await gate.stopSession(2),'stopped');
    assert.deepEqual(setupResult.calls,[['catalog',42],['readiness'],['admit','Synthetic-Recording_42'],['stop'],
        ['catalog',42],['readiness'],['admit','Synthetic-Recording_42'],['stop']]);
});
test('提供元が拒否/未利用を示したらセッションを作らない',async()=>{
    for(const [status,expected] of [['refused','provider-refused'],['unavailable','provider-unavailable']]){
        const setupResult=setup({begin:{status}});
        const gate=new Boundary({...TEST_PROFILE,enabled:true,...setupResult});
        assert.deepEqual(await gate.startRecording(42),{status:expected});
        assert.equal(await gate.stopSession(1),'no-such-session');
        assert.equal(setupResult.calls.filter(([action])=>action==='admit').length,1);
    }
});
test('開始応答が不明なら自動再試行せず、二重送出も一覧の公開もしない',async()=>{
    for(const options of [{beginError:true},{begin:{status:'accepted',handle:null}},{begin:{status:'fake'}},{begin:null}]){
        const setupResult=setup(options);
        const gate=new Boundary({...TEST_PROFILE,enabled:true,...setupResult});
        assert.deepEqual(await gate.startRecording(42),{status:'provider-outcome-unknown'});
        assert.deepEqual(await gate.startRecording(42),{status:'provider-outcome-unknown'});
        assert.deepEqual(await gate.listRecordings(),{status:'provider-outcome-unknown'});
        assert.equal(await gate.stopSession(1),'no-such-session');
        assert.equal(setupResult.calls.filter(([action])=>action==='admit').length,1);
    }
});
test('停止を確認できないなら枠を解放しない。明示停止だけ再確認可',async()=>{
    let attempts=0;
    const setupResult=setup({begin:accepted(async()=>{
        attempts++;
        if(attempts===1) throw Error('unreturned provider internal error');
        return attempts===2 ? 'unconfirmed' : 'stopped';
    })});
    const gate=new Boundary({...TEST_PROFILE,enabled:true,...setupResult});
    const opened=await gate.startRecording(42);
    assert.equal(await gate.stopSession(opened.sessionId),'stop-unconfirmed');
    assert.equal(attempts,1);
    assert.deepEqual(await gate.startRecording(42),{status:'busy'});
    assert.equal(await gate.stopSession(opened.sessionId),'stop-unconfirmed');
    assert.equal(attempts,2);
    assert.equal(await gate.stopSession(opened.sessionId),'stopped');
    assert.equal(attempts,3);
    assert.deepEqual(await gate.startRecording(42),{status:'accepted',sessionId:2});
});

test('GUI参照を渡してもEPGStationは2用途の正式承認が揃うまで開始しない',async()=>{
    const {catalog,provider,calls}=setup();
    const gui={enabled:true,deviceAuthentication:{mode:'individual',profileRef:'Auth_Ref'},
        protectedOutput:{mode:'shared',profileRef:'Output_Ref'}};
    const approved=[];
    const integrations={catalog,provider,receiverRef:'Synthetic_Receiver',
    deviceSessions:{async acquire(target){return {
        target,expiresAtMs:10000,invalidation:new AbortController().signal,isCurrent:()=>true,release:()=>{},
    };}},sourceBinding:{productRef:'Synthetic_Product',instanceRef:'Synthetic_Instance'},
        clock:()=>10,profileAuthority:{async authorizeSourceProfile(binding){
            approved.push(binding.purpose);
            return {...binding,capability:'authorized-source',
                usage:binding.mode==='shared'?'approved-shared-use':'individual-only',expiresAtMs:1000};
        }}};
    const off=Boundary.fromGui({enabled:true,profile:{mode:'shared',profileRef:'Old_Receiver'}},integrations);
    assert.deepEqual(await off.startRecording(42),{status:'disabled'});
    assert.deepEqual(calls,[]);
    const ready=Boundary.fromGui(gui,integrations);
    const handle=await ready.startRecording(42);
    assert.deepEqual(handle,{status:'accepted',sessionId:1});
    assert.deepEqual(approved,['device-authentication','protected-output']);
    assert.equal(await ready.stopSession(handle.sessionId),'stopped');
});
