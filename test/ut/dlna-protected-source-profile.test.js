'use strict';
const assert = require('node:assert/strict');
const {test} = require('node:test');
const Core = require('../../dist/model/dlna/protected/core/ProtectedSourceCoordinator').default;
const productRef = 'TestProduct';
const instanceRef = 'DeviceInstanceA';
const nonSecretItem = {itemId:'Synthetic-42',title:'合成',protection:'protected',publication:'allowed',sourceAssetId:'Fixture_42'};
const bindingWith = (purpose,mode,profileRef=mode+'-profile')=>({purpose,mode,profileRef,productRef,instanceRef});
const settings = (mode,profileRef=mode+'-profile')=>({deviceAuthentication:{mode,profileRef},protectedOutput:{mode,profileRef}});
const pair = mode=>({deviceAuthentication:bindingWith('device-authentication',mode),protectedOutput:bindingWith('protected-output',mode)});
const allow = (binding,overrides={})=>({...binding,capability:'authorized-source',
    usage:binding.mode==='shared'?'approved-shared-use':'individual-only',expiresAtMs:500,...overrides});

function fixture({profiles=settings('individual'), approval=allow, sourceBinding={productRef,instanceRef}, clockStart=100}={}){
    const calls=[];
    let now=clockStart, stopped=0, readyThen=undefined;
    const auth={async authorizeSourceProfile(binding){
        calls.push(['authority',binding]);
        return typeof approval==='function'?approval(binding):approval;
    }};
    const options={
        enabled:true, profiles, sourceBinding, profileAuthority:auth, clock:()=>now,
        receiverRef:'Synthetic_Receiver',
    deviceSessions:{async acquire(target){return {
        target,expiresAtMs:10000,invalidation:new AbortController().signal,isCurrent:()=>true,release:()=>{},
    };}},
        validateItemId:id=>typeof id==='string'&&id==='Synthetic-42',
        catalog:{async listItems(){calls.push(['list']);return [nonSecretItem];},async getItem(){calls.push(['lookup']);return nonSecretItem;}},
        provider:{async getReadiness(binding){calls.push(['ready',binding]);if(readyThen!==undefined)now=readyThen;return 'ready';},
            async beginWithVerifiedDeviceSession(assetId,binding){calls.push(['admit',assetId,binding]);return {status:'accepted',handle:{async stop(){stopped++;return 'stopped';}}};}},
    };
    return {options,calls,clock:n=>{now=n;},advanceOnReady:n=>{readyThen=n;},stopCount:()=>stopped};
}

test('一覧・開始には信頼される提供元と対象識別子つき参照が必須',async()=>{
    for(const change of [{profileAuthority:undefined},{profiles:undefined},{sourceBinding:undefined},
        {profiles:settings('shared','')},
        {profiles:settings('automatically-share','profileA')},
        {profiles:settings('individual','../not-valid')},
        {profiles:settings('shared','https://example.invalid/profile')},
        {sourceBinding:{instanceRef:'DeviceInstanceA',productRef:'bad/value'}}]){
        const {options,calls}=fixture();
        const boundary=new Core({...options,...change});
        assert.deepEqual(await boundary.listItems(),{status:'profile-not-configured'});
        assert.deepEqual(await boundary.startItem('Synthetic-42'),{status:'profile-not-configured'});
        assert.deepEqual(calls,[]);
    }
});
test('共用と個別を選べるが、対象製品・機器・プロファイル・用途が一致する権限判定が必要',async()=>{
    for(const mode of ['individual','shared']){
        const profiles=settings(mode);
        profiles.deviceAuthentication.extra='must not forward this';
        const f=fixture({profiles}); 
        const core=new Core(f.options);
        assert.deepEqual(await core.listItems(),{status:'ok',items:[{itemId:'Synthetic-42',title:'合成'}]});
        const result=await core.startItem('Synthetic-42');
        const expected=pair(mode);
        const approvalCalls=[['authority',expected.deviceAuthentication],['authority',expected.protectedOutput]];
        assert.deepEqual(result,{status:'accepted',sessionId:1});
        assert.deepEqual(f.calls,[...approvalCalls,['ready',expected],['list'],
            ...approvalCalls,['lookup'],['ready',expected],['admit','Fixture_42',expected]]);
        assert.equal(await core.stopSession(result.sessionId),'stopped');
        assert.equal(f.stopCount(),1);
    }
});
test('共用の設定だけでは許諾しない。各不一致・撤回・受信のみを閉じる',async()=>{
    for(const over of [null,{capability:'sink-only'},{capability:'revoked'},{usage:'individual-only'},{usage:'unknown'},
        {profileRef:'another'},{productRef:'wrong-product'},{instanceRef:'wrong-instance'},{mode:'individual'}]){
        const f=fixture({profiles:settings('shared'),approval:p=>over===null?null:allow(p,over)});
        const core=new Core(f.options);
        assert.deepEqual(await core.listItems(),{status:'profile-denied'});
        assert.deepEqual(await core.startItem('Synthetic-42'),{status:'profile-denied'});
        assert.deepEqual(f.calls.map(x=>x[0]),['authority','authority']);
    }
    const f=fixture({approval:p=>allow(p,{usage:'approved-shared-use'})});
    assert.deepEqual(await new Core(f.options).startItem('Synthetic-42'),{status:'profile-denied'});
});
test('期限切れ・破損した期限とクロックの異常は掲載・配信しない',async()=>{
    for(const expiresAtMs of [100,99,Infinity,NaN,undefined,'400']){
        const f=fixture({approval:p=>allow(p,{expiresAtMs})});
        const core=new Core(f.options);
        assert.deepEqual(await core.listItems(),{status:'profile-expired'});
        assert.deepEqual(await core.startItem('Synthetic-42'),{status:'profile-expired'});
        assert.deepEqual(f.calls.map(x=>x[0]),['authority','authority']);
    }
    const f=fixture({clockStart:NaN});
    assert.deepEqual(await new Core(f.options).startItem('Synthetic-42'),{status:'profile-expired'});
});
test('開始準備中に期限が切れたら提供元に開始要求を送らない',async()=>{
    const f=fixture();
    f.advanceOnReady(500);
    const core=new Core(f.options);
    assert.deepEqual(await core.startItem('Synthetic-42'),{status:'profile-expired'});
    assert.deepEqual(f.calls.map(x=>x[0]),['authority','authority','lookup','ready']);
});
test('カタログ結果を待つ間に期限が切れても一覧を公開しない',async()=>{
    const f=fixture();
    const core=new Core({...f.options,catalog:{...f.options.catalog,async listItems(){f.clock(500);return [nonSecretItem];}}});
    assert.deepEqual(await core.listItems(),{status:'profile-expired'});
});
test('権限提供元の失敗時は情報漏えいも別経路への自動切替もせず停止',async()=>{
    const f=fixture({approval:()=>{throw Error('private backend message');}});
    const core=new Core(f.options);
    assert.deepEqual(await core.listItems(),{status:'profile-unavailable'});
    assert.deepEqual(await core.startItem('Synthetic-42'),{status:'profile-unavailable'});
    assert.deepEqual(f.calls.map(x=>x[0]),['authority','authority']);
});
test('開始後に期限が切れても、既存セッションだけは確実に停止できる',async()=>{
    const f=fixture();
    const core=new Core(f.options);
    const active=await core.startItem('Synthetic-42');
    assert.deepEqual(active,{status:'accepted',sessionId:1});
    f.clock(501);
    assert.deepEqual(await core.listItems(),{status:'profile-expired'});
    assert.equal(await core.stopSession(active.sessionId+1),'no-such-session');
    assert.equal(await core.stopSession(active.sessionId),'stopped');
    assert.deepEqual(await core.startItem('Synthetic-42'),{status:'profile-expired'});
    assert.equal(f.stopCount(),1);
    assert.equal(f.calls.filter(([op])=>op==='admit').length,1);
});

test('別参照または同じ参照でも各用途を個別に判定し、受信向け/片方だけの承認を拒否',async()=>{
    const profiles={deviceAuthentication:{mode:'individual',profileRef:'Auth_Ref'},protectedOutput:{mode:'shared',profileRef:'Output_Ref'}};
    const good=fixture({profiles});
    assert.deepEqual(await new Core(good.options).startItem('Synthetic-42'),{status:'accepted',sessionId:1});
    assert.deepEqual(good.calls.filter(([action])=>action==='authority').map(([,p])=>[p.purpose,p.profileRef]),
        [['device-authentication','Auth_Ref'],['protected-output','Output_Ref']]);
    for(const missing of ['device-authentication','protected-output']){
        const f=fixture({profiles:settings('shared'),approval:b=> b.purpose===missing ?
            allow(b,{purpose:'receiving'}) : allow(b)});
        assert.deepEqual(await new Core(f.options).startItem('Synthetic-42'),{status:'profile-denied'});
        assert.equal(f.calls.some(([a])=>a==='admit'),false);
    }
    const denied=fixture({profiles:settings('individual'),approval:b=>b.purpose==='protected-output'?null:allow(b)});
    assert.deepEqual(await new Core(denied.options).listItems(),{status:'profile-denied'});
});

test('どちらか先に切れる期限を使い、準備中に短い方が切れれば開始しない',async()=>{
    const f=fixture({approval:b=>allow(b,{expiresAtMs:b.purpose==='device-authentication'?500:420})});
    f.advanceOnReady(420);
    assert.deepEqual(await new Core(f.options).startItem('Synthetic-42'),{status:'profile-expired'});
    assert.equal(f.calls.some(([a])=>a==='admit'),false);
});

test('GUIの読取・保存入力は参照だけを返し、秘密フィールドと旧受信用登録にアクセスしない',()=>{
    const {protectedSourceGuiView,protectedSourceGuiSelection}=require('../../dist/model/dlna/protected/ProtectedSourceGuiSelection');
    const makeSelection=(mode,profileRef)=>Object.defineProperty({mode,profileRef},'secret',{enumerable:true,get(){assert.fail('private material accessed');}});
    const input={
        enabled:true,
        deviceAuthentication:makeSelection('individual','Auth_Ref'),
        protectedOutput:makeSelection('shared','Output_Ref'),
    };
    Object.defineProperty(input,'receiverSettings',{enumerable:true,get(){assert.fail('receiver settings accessed');}});
    Object.defineProperty(input,'credential',{enumerable:true,get(){assert.fail('private material accessed');}});
    const expected={enabled:true,deviceAuthentication:{mode:'individual',profileRef:'Auth_Ref'},
        protectedOutput:{mode:'shared',profileRef:'Output_Ref'}};
    assert.deepEqual(protectedSourceGuiView(input),expected);
    const accepted=protectedSourceGuiSelection(input);
    assert.deepEqual(accepted,{enabled:true,profiles:{deviceAuthentication:expected.deviceAuthentication,
        protectedOutput:expected.protectedOutput}});
    assert.doesNotMatch(JSON.stringify({accepted,view:protectedSourceGuiView(input)}),/receiverSettings|credential|secret/);
    assert.deepEqual(protectedSourceGuiSelection({enabled:true,profile:makeSelection('shared','Old_Receiver')}),{enabled:false});
    assert.deepEqual(protectedSourceGuiSelection({enabled:true,deviceAuthentication:expected.deviceAuthentication}),{enabled:false});
    assert.deepEqual(protectedSourceGuiSelection({...expected,protectedOutput:makeSelection('shared','Auth_Ref')}),{enabled:false});
    assert.deepEqual(protectedSourceGuiSelection({...expected,protectedOutput:makeSelection('individual','Auth_Ref')}),
        {enabled:true,profiles:{deviceAuthentication:expected.deviceAuthentication,protectedOutput:expected.deviceAuthentication}});
});

test('valid Source profiles cannot admit output without a live matching receiver session', async () => {
    const missing = fixture();
    delete missing.options.deviceSessions;
    assert.deepEqual(await new Core(missing.options).startItem('Synthetic-42'), { status: 'not-configured' });
    assert.equal(missing.calls.some(([op]) => op === 'admit'), false);

    const mismatch = fixture();
    const authority = mismatch.options.deviceSessions;
    let releases = 0;
    mismatch.options.deviceSessions = { async acquire(target, signal) {
        const lease = await authority.acquire(target, signal);
        return { ...lease, target: { ...target, receiverRef: 'Different_Receiver' }, release: () => { releases++; } };
    } };
    assert.deepEqual(await new Core(mismatch.options).startItem('Synthetic-42'), { status: 'device-session-denied' });
    assert.equal(mismatch.calls.some(([op]) => op === 'admit'), false);
    assert.equal(releases, 1);
});
