'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Gate = require('../../dist/model/operator/recording/TsServiceIdentityGate').default;
const { section, packetize, pat, pmt, sdt, eit } = require('../support/ts-identity-fixture');
const concat = (...packets) => Buffer.concat(packets);
const channelId = 200001;

test('PAT・PMT・同じTSIDとONIDがそろうまで書き込まない', () => {
    for (const network of [sdt(), eit()]) {
        const gate = new Gate(channelId);
        assert.equal(gate.push(pat()), null);
        assert.equal(gate.push(pmt()), null);
        assert.deepEqual(gate.push(network), concat(pat(), pmt(), network));
    }
});

test('同じSIDの別ONID、別SID、別TSIDを拒否する', () => {
    for (const input of [
        concat(pat(), pmt(), sdt(99)),
        concat(pat(7), pmt(7), sdt()),
        concat(pat(), pmt(7), sdt()),
        concat(pat(), pmt(), sdt(2, 99)),
        concat(pat(), pmt(), eit(2, 3, 7)),
    ]) assert.equal(new Gate(channelId).push(input), null);
});

test('CRC不正・current_next=0は同一性の証拠としない', () => {
    for (const [a,b,c] of [[pat(), pmt(), sdt()], [pat(), pmt(), eit()]]) {
        const invalid = Buffer.from(c);
        invalid[10] ^= 1;
        assert.equal(new Gate(channelId).push(concat(a,b,invalid)), null);
    }
    assert.equal(new Gate(channelId).push(concat(pat(), pmt(), sdt(2, 3, {current:false}))), null);
    assert.equal(new Gate(channelId).push(concat(pat(1,3,0x100,{current:false}),pmt(),sdt())), null);
});

test('複数パケットPATを再構築し、途中のcontinuity欠落は拒否する', () => {
    const entries = [];
    for (let sid=50;sid<110;sid++) entries.push(sid >> 8, sid & 255, 0xe1, 1);
    entries.push(0,1,0xe1,0);
    const multi = packetize(0, section(0,3,entries));
    assert.ok(multi.length > 188);
    const valid = concat(multi,pmt(),sdt());
    assert.deepEqual(new Gate(channelId).push(valid), valid);
    const broken = Buffer.from(multi);
    broken[188 + 3] = 0x17;
    assert.equal(new Gate(channelId).push(concat(broken,pmt(),sdt())), null);
});

test('ネットワーク情報は別のTSIDのPATに流用しない', () => {
    const gate = new Gate(channelId);
    assert.equal(gate.push(sdt(2, 9)), null);
    assert.equal(gate.push(concat(pat(),pmt())), null);
    const good = sdt(2,3);
    good[3] = 0x11;
    assert.deepEqual(gate.push(good), concat(pat(),pmt(),good));
});

test('program restart requires live present EIT and fresh PAT/PMT after proof',()=>{
    const {presentEvent}=require('../support/ts-identity-fixture');
    const startAt=Date.UTC(2026,10,30,0,0,0),now=startAt+10000;
    const make=()=>new Gate(channelId,{eventId:123,startAt},()=>now);
    const good=presentEvent(2,3,1,123,startAt);
    for(const bad of [
        presentEvent(2,3,1,124,startAt),
        presentEvent(2,3,1,123,startAt-60000),
        presentEvent(2,3,1,123,startAt,{following:true}),
        presentEvent(2,3,1,123,startAt,{runningStatus:2}),
        presentEvent(2,3,1,123,startAt,{durationSec:null}),
        presentEvent(99,3,1,123,startAt),
    ]) assert.equal(make().push(concat(bad,pat(),pmt(),sdt())),null);
    const gate=make();
    assert.equal(gate.push(concat(pat(),pmt(),sdt(),good)),null);
    assert.deepEqual(gate.push(concat(pat(),pmt())),concat(pat(),pmt()));
});
test('expired or superseded present proof cannot authorize writes',()=>{
    const {presentEvent}=require('../support/ts-identity-fixture');
    const startAt=Date.UTC(2026,10,30,0,0,0);let now=startAt+1000;
    const gate=new Gate(channelId,{eventId:123,startAt},()=>now);
    assert.equal(gate.push(presentEvent(2,3,1,123,startAt)),null);
    now+=10001;
    assert.equal(gate.push(concat(pat(),pmt())),null);
    assert.equal(gate.push(presentEvent(2,3,1,123,startAt,{cc:1})),null);
    assert.equal(gate.push(presentEvent(2,3,1,124,startAt,{cc:2})),null);
    assert.equal(gate.push(concat(pat(),pmt())),null);
});
