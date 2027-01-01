'use strict';
require('reflect-metadata');
const test=require('node:test');
const assert=require('node:assert/strict');
const {DataSource}=require('typeorm');
const Program=require('../../dist/db/entities/Program').default;
const ProgramDB=require('../../dist/model/db/ProgramDB').default;
test('SQLite: 部分EPG取得は未取得局の現行番組と保存期間内の履歴を保持する',async t=>{
    const source=new DataSource({type:'better-sqlite3',database:':memory:',entities:[Program],synchronize:true});
    await source.initialize();t.after(()=>source.destroy());
    const logger={getLogger:()=>({system:{info(){},warn(){},error(){},debug(){}}})};
    const db=new ProgramDB(logger,{getConfig:()=>({})},{getConnection:async()=>source},{run:fn=>fn()});
    const now=Date.now(), hour=3600000;
    const channels={1:{1:{id:100001,type:'GR',channel:'13'},2:{id:100002,type:'GR',channel:'14'}}};
    const p=(sid,eid,startAt,duration=hour)=>({id:(100000+sid)*100000+eid,eventId:eid,networkId:1,serviceId:sid,name:'番組'+eid,startAt,duration,isFree:true});
    const old=p(1,1,now-48*hour),history=p(1,2,now-2*hour),a=p(1,3,now),b=p(2,4,now),replacement=p(1,5,now);
    await db.insert(channels,[old,history,a,b]);
    await db.insert(channels,[replacement],[],{now,retentionThreshold:now-24*hour,replaceChannelIds:[100001]});
    const ids=(await source.getRepository(Program).find()).map(row=>row.id).sort((a,b)=>a-b);
    assert.deepEqual(ids,[history.id,replacement.id,b.id].sort((a,b)=>a-b));
});

test('SQLite: 明示除外SIDは部分取得保護の対象外、履歴は保存する',async t=>{
    const source=new DataSource({type:'better-sqlite3',database:':memory:',entities:[Program],synchronize:true});
    await source.initialize();t.after(()=>source.destroy());
    const logger={getLogger:()=>({system:{info(){},warn(){},error(){},debug(){}}})};
    const db=new ProgramDB(logger,{getConfig:()=>({})},{getConnection:async()=>source},{run:fn=>fn()});
    const now=Date.now(), hour=3600000;
    const channels={1:{1:{id:100001,type:'GR',channel:'13'},2:{id:100002,type:'GR',channel:'14'},3:{id:100003,type:'GR',channel:'15'}}};
    const p=(sid,eid,startAt)=>({id:(100000+sid)*100000+eid,eventId:eid,networkId:1,serviceId:sid,name:'番組'+eid,startAt,duration:hour,isFree:true});
    const a=p(1,1,now), b=p(2,2,now), oldB=p(2,3,now-2*hour), c=p(3,4,now), replacement=p(1,5,now);
    await db.insert(channels,[a,b,oldB,c]);
    await db.insert(channels,[replacement],[],{now,retentionThreshold:now-24*hour,replaceChannelIds:[100001],excludedServiceIds:[2]});
    const ids=(await source.getRepository(Program).find()).map(row=>row.id).sort((a,b)=>a-b);
    assert.deepEqual(ids,[oldB.id,c.id,replacement.id].sort((a,b)=>a-b));
});

test('SQLite: same-station truncated snapshots preserve gaps, tails, undefined events and fresh EIT',async t=>{
    const source=new DataSource({type:'better-sqlite3',database:':memory:',entities:[Program],synchronize:true});
    await source.initialize();t.after(()=>source.destroy());
    const logger={getLogger:()=>({system:{info(){},warn(){},error(){},debug(){}}})};
    const db=new ProgramDB(logger,{getConfig:()=>({})},{getConnection:async()=>source},{run:fn=>fn()});
    const now=Date.now(), hour=3600000;
    const channels={1:{1:{id:100001,type:'GR',channel:'13'},2:{id:100002,type:'GR',channel:'14'}}};
    const p=(sid,eid,startAt,duration=hour)=>({id:(100000+sid)*100000+eid,eventId:eid,networkId:1,serviceId:sid,name:'番組'+eid,startAt,duration,isFree:true});
    const covered=p(1,1,now),gap=p(1,2,now+hour),tail=p(1,3,now+4*hour),covered2=p(1,4,now+2*hour);
    const eit=p(1,5,now+2*hour),excluded=p(2,6,now+4*hour),history=p(2,7,now-2*hour);
    const repo=source.getRepository(Program);
    await db.insert(channels,[covered,gap,tail,covered2,eit,excluded,history]);
    await repo.update(eit.id,{eitReceivedAt:now,eitStartAt:eit.startAt,eitEndAt:eit.startAt+hour});
    const first=p(1,8,now),second=p(1,9,now+2*hour),unknown=p(1,10,now+4*hour,1);
    await db.insert(channels,[first,second,unknown],[],{now,retentionThreshold:now-24*hour,
        replaceChannelIds:[100001,100002],excludedChannelIds:[100002],preserveUncovered:true});
    const ids=(await repo.find()).map(row=>row.id).sort((a,b)=>a-b);
    assert.deepEqual(ids,[gap,tail,eit,history,first,second,unknown].map(row=>row.id).sort((a,b)=>a-b));
    // A failing insertion rolls back every prior deletion. (Duplicate incoming ids no longer fail.)
    await source.query("CREATE TRIGGER reject_program BEFORE INSERT ON program WHEN NEW.eventId = 9 BEGIN SELECT RAISE(ABORT, 'test failure'); END");
    await assert.rejects(db.insert(channels,[first,second],[],{now,retentionThreshold:now-24*hour,
        replaceChannelIds:[100001],preserveUncovered:true}),/InsertError/);
    assert.deepEqual((await repo.find()).map(row=>row.id).sort((a,b)=>a-b),ids);
});

test('SQLite: differential update rolls back deleted and written rows when any insert fails',async t=>{
    const source=new DataSource({type:'better-sqlite3',database:':memory:',entities:[Program],synchronize:true});
    await source.initialize();t.after(()=>source.destroy());
    const logger={getLogger:()=>({system:{info(){},warn(){},error(){},debug(){}}})};
    const db=new ProgramDB(logger,{getConfig:()=>({})},{getConnection:async()=>source},{run:fn=>fn()});
    const now=Date.now(),channels={1:{1:{id:100001,type:'GR',channel:'13'}}};
    const p=eid=>({id:10000100000+eid,eventId:eid,networkId:1,serviceId:1,name:'番組'+eid,startAt:now,duration:60000,isFree:true});
    await db.insert(channels,[p(1),p(2)]);
    const repo=source.getRepository(Program);
    await source.query("CREATE TRIGGER reject_program BEFORE INSERT ON program WHEN NEW.eventId = 4 BEGIN SELECT RAISE(ABORT, 'test failure'); END");
    await assert.rejects(db.update(channels,{insert:[p(3),p(4)],update:[{...p(1),name:'更新'}],delete:[p(2).id]}),/UpdateError/);
    assert.deepEqual((await repo.find()).map(r=>[r.id,r.name]).sort(),[[p(1).id,p(1).name],[p(2).id,p(2).name]].sort());
    await source.query('DROP TRIGGER reject_program');
    await db.update(channels,{insert:[p(3)],update:[{...p(1),name:'更新'}],delete:[p(2).id]});
    assert.deepEqual((await repo.find()).map(r=>[r.id,r.name]).sort(),[[p(1).id,'更新'],[p(3).id,p(3).name]].sort());
});
