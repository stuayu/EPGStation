'use strict';
require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const Manager = require('../../dist/model/service/stream/manager/StreamManageModel').default;
const Execution = require('../../dist/model/ExecutionManagementModel').default;
const logger = { getLogger: () => ({ stream: { info() {}, error() {} }, system: { error() {} } }) };
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
function setup() {
    const events = [];
    const sessions = { attachStream() {}, emit: (_a, _b, event) => events.push(event.errorCode), stop: () => events.push('session-stop') };
    return { manager: new Manager(logger, new Execution(logger), { notifyClient() {} }, sessions), events };
}
function stream(start = async () => {}, stop = async () => {}) {
    return { start, stop, setExitStream(fn) { this.exit = fn; }, getInfo() { return {}; }, keep() {} };
}
const context = { playbackSessionId: 's', generation: 1 };

test('起動中の終了は開始成功を通知せず回収する', async () => {
    const { manager, events } = setup(); let stopped = 0;
    const s = stream(async () => s.exit(), async () => { stopped++; s.exit(); });
    await assert.rejects(manager.start(s, context));
    assert.equal(stopped, 1); assert.deepEqual(events, ['session-stop']); assert.equal(manager.getStreamInfos().length, 0);
});
test('他配信の開始待ちを停止が妨げられない', async () => {
    const { manager } = setup(); const entered = deferred(); const gate = deferred(); let stopped = 0;
    const id = await manager.start(stream(async () => {}, async () => { stopped++; }));
    const pending = manager.start(stream(async () => { entered.resolve(); await gate.promise; }));
    await entered.promise; await manager.stop(id); assert.equal(stopped, 1); gate.resolve(); await pending;
});
test('開始失敗後の停止を再試行して元のエラーと世代終了を保持する', async () => {
    const { manager, events } = setup(); let stops = 0;
    const s = stream(async () => { throw new Error('start failed'); }, async () => { if (++stops === 1) throw new Error('stop failed'); });
    await assert.rejects(manager.start(s, context), /start failed/);
    assert.equal(stops, 2); assert.deepEqual(events, ['session-stop']); assert.equal(manager.getStreamInfos().length, 0);
});
test('同一プロセスで使用済みの ID を再利用しない', async () => {
    const { manager } = setup(); const id = await manager.start(stream()); await manager.stop(id);
    const next = await manager.start(stream()); assert.notEqual(next, id); await manager.stop(id); assert.equal(manager.getStreamInfos().length, 1);
});
test('開始中の停止は遅れて確保した資源を一度だけ回収する', async () => {
    const { manager, events } = setup(); const entered = deferred(); const gate = deferred(); let id; let stops = 0;
    const s = stream(async value => { id = value; entered.resolve(); await gate.promise; }, async () => { stops++; s.exit(); });
    const pending = manager.start(s, context); await entered.promise;
    const stop = manager.stop(id); const stopAgain = manager.stop(id);
    assert.throws(() => manager.keep(id), /StreamIsUndefined/);
    gate.resolve(); await assert.rejects(pending, /StreamStartCancelled/); await Promise.all([stop, stopAgain]);
    assert.equal(stops, 1); assert.deepEqual(events, ['session-stop']); assert.equal(manager.getStreamInfos().length, 0);
});
test('停止失敗は残して後から再試行でき、停止中の延長は拒否する', async () => {
    const { manager } = setup(); const gate = deferred(); let stops = 0;
    const id = await manager.start(stream(async () => {}, async () => { if (++stops === 1) { await gate.promise; throw new Error('stop failed'); } }));
    const stopping = manager.stop(id); assert.throws(() => manager.keep(id), /StreamIsUndefined/);
    gate.resolve(); await assert.rejects(stopping, /stop failed/); assert.equal(manager.getStreamInfos().length, 1);
    await manager.stop(id); assert.equal(stops, 2); assert.equal(manager.getStreamInfos().length, 0);
});
test('開始と2回の後始末が失敗しても元のエラーを返し、管理一覧で再試行できる', async () => {
    const { manager, events } = setup(); let stops = 0;
    await assert.rejects(manager.start(stream(async () => { throw new Error('original'); }, async () => { if (++stops < 3) throw new Error('cleanup'); }), context), /original/);
    assert.deepEqual(events, ['session-stop']); assert.equal(manager.getStreamInfos().length, 1);
    await manager.stopAll(); assert.equal(manager.getStreamInfos().length, 0);
});
test('固まった開始は期限で失敗し、後続の開始と停止を塞がない', async t => {
    const original = Manager.startTimeoutMs; Manager.startTimeoutMs = 30;
    t.after(() => { Manager.startTimeoutMs = original; });
    const { manager } = setup(); const gate = deferred(); let stops = 0;
    const hung = manager.start(stream(() => gate.promise, async () => { stops++; }));
    await assert.rejects(hung, /StreamStartTimeout/);
    await manager.start(stream());
    assert.equal(manager.getStreamInfos().length, 1);
    gate.resolve(); await new Promise(resolve => setImmediate(resolve));
    assert.equal(stops, 2); // 開始失敗時の回収と、遅れて確保された資源の回収
});
test('順番待ちの配信は、先行の開始を待たずに停止でき、後続は先行を追い越さない', async () => {
    const { manager } = setup(); const entered = deferred(); const gate = deferred(); const started = [];
    const first = manager.start(stream(async () => { entered.resolve(); await gate.promise; }));
    await entered.promise;
    let waitingId;
    const waiting = stream(async () => { started.push('waiting'); });
    const pending = manager.start(waiting);
    await new Promise(resolve => setImmediate(resolve));
    const third = manager.start(stream(async () => { started.push('third'); }));
    await new Promise(resolve => setImmediate(resolve));
    // 登録順は first, waiting, third。ID は連番なので昇順の2番目が順番待ちの配信
    waitingId = manager.getStreamInfos().map(item => item.streamId).sort((a, b) => a - b)[1];
    await manager.stop(waitingId); await assert.rejects(pending, /StreamStartCancelled/);
    assert.deepEqual(started, []);
    gate.resolve(); await Promise.all([first, third]); assert.deepEqual(started, ['third']);
});
test('停止の失敗は自動で再試行して配信を残さない', async t => {
    const original = Manager.stopRetryDelaysMs; Manager.stopRetryDelaysMs = [10];
    t.after(() => { Manager.stopRetryDelaysMs = original; });
    const { manager, events } = setup(); let stops = 0;
    const id = await manager.start(stream(async () => {}, async () => { if (++stops === 1) throw new Error('kill'); }), context);
    await assert.rejects(manager.stop(id), /kill/);
    await new Promise(resolve => setTimeout(resolve, 60));
    assert.equal(stops, 2); assert.equal(manager.getStreamInfos().length, 0); assert.ok(events.includes('STREAM_STOPPED'));
});
