'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const { loadClientTs } = require('../support/clientTsLoader');
const { startHlsKeepAlive } = loadClientTs(path.resolve(__dirname, '../../client/src/util/HlsKeepAlive.ts'));
const Subscriptions = loadClientTs(path.resolve(__dirname, '../../client/src/components/video/native/NativeSubscriptions.ts')).default;
const flush = () => new Promise(resolve => setImmediate(resolve));

for (let failed = 0; failed < 6; failed++) {
    test('ネイティブ購読の部分失敗と再入場 ' + failed, async t => {
        t.mock.method(console, 'warn', () => {});
        const group = new Subscriptions();
        const removed = [];
        const warnings = [];
        const listeners = Array.from({ length: 6 }, (_, i) => async () => {
            if (i === failed) throw new Error('rejected');
            return { remove: async () => removed.push(i) };
        });
        const open = group.open(listeners.slice(0, 3), listeners.slice(3).map((fn, i) => [String(i + 3), fn]), name => warnings.push(name));
        if (failed < 3) await assert.rejects(open, /rejected/);
        else assert.equal(await open, true);
        assert.equal(group.ready, failed >= 3);
        assert.deepEqual(warnings, failed < 3 ? [] : [String(failed)]);
        group.dispose();
        group.dispose();
        await flush();
        assert.deepEqual(removed.sort(), [0, 1, 2, 3, 4, 5].filter(i => i !== failed));
        const retry = new Subscriptions();
        assert.equal(await retry.open([async () => ({ remove: async () => removed.push(6) })], [], assert.fail), true);
        retry.dispose();
        await flush();
        assert.equal(removed.length, 6);
    });
}

for (const reason of ['timeout', 'leave']) {
    test('登録中の ' + reason + ' と遅れて成功する購読・解除失敗', async t => {
        t.mock.timers.enable({ apis: ['setTimeout'] });
        const error = t.mock.method(console, 'error', () => {});
        const group = new Subscriptions();
        let resolveLate;
        let removed = 0;
        const pending = group.open([
            async () => ({ remove: () => { throw new Error('remove'); } }),
            () => new Promise(resolve => { resolveLate = resolve; }),
        ], [], assert.fail);
        await flush();
        if (reason === 'timeout') {
            t.mock.timers.tick(10001);
            await assert.rejects(pending, /timeout/);
        } else {
            group.dispose();
            assert.equal(await pending, false);
        }
        resolveLate({ remove: async () => removed++ });
        await flush();
        assert.equal(error.mock.callCount(), 1);
        assert.equal(removed, 1);
        assert.equal(group.ready, false);
    });
}

test('延長の重複を防ぎ、離脱時は通信を中断して遅い404を無視する', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let calls = 0, signal, reject;
    const stop = startHlsKeepAlive({ keep: (id, timeout, cancel) => {
        assert.equal(id, 4);
        assert.equal(timeout, 2000);
        signal = cancel;
        calls++;
        return new Promise((_, fail) => { reject = fail; });
    } }, 4, assert.fail);
    t.mock.timers.tick(10000);
    t.mock.timers.tick(21000);
    assert.equal(calls, 1);
    stop();
    assert.equal(signal.aborted, true);
    reject({ response: { status: 404 } });
    await flush();
    assert.equal(calls, 1);
});

for (const [status, expected] of [[404, 1], [401, 1], [500, 2], [408, 2], [undefined, 2]]) {
    test('延長のエラー種別と再送間隔 ' + status, async t => {
        t.mock.timers.enable({ apis: ['setTimeout'] });
        t.mock.method(console, 'error', () => {});
        let calls = 0, lost = 0;
        const stop = startHlsKeepAlive({ keep: async () => { calls++; throw { response: { status } }; } }, 3, () => lost++);
        t.mock.timers.tick(10000);
        await flush();
        assert.equal(calls, 1);
        t.mock.timers.tick(1000);
        await flush();
        assert.equal(calls, expected);
        assert.equal(lost, status === 404 ? 1 : 0);
        stop();
    });
}

test('即時に失敗する通信断は、失効前の復旧を拾う', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    t.mock.method(console, 'error', () => {});
    let now = 0;
    const succeeded = [];
    const stop = startHlsKeepAlive({ keep: async () => {
        if (now < 12000) throw new Error('refused');
        succeeded.push(now);
    } }, 3, assert.fail);
    for (now = 1000; now <= 14000; now += 1000) { t.mock.timers.tick(1000); await flush(); }
    assert.deepEqual(succeeded, [12000]);
    stop();
});

test('配信 ID を関数で渡した場合は、404 の後も次の配信を延長する', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let id = 1, lost = 0;
    const calls = [];
    const stop = startHlsKeepAlive({ keep: async value => {
        calls.push(value);
        if (value === 1) throw { response: { status: 404 } };
    } }, () => id, () => lost++);
    t.mock.timers.tick(10000);
    await flush();
    id = 2;
    t.mock.timers.tick(10000);
    await flush();
    assert.deepEqual(calls, [1, 2]);
    assert.equal(lost, 1);
    stop();
});

test('番組情報なし、音声未確定、ステレオ、二か国語を区別する', async () => {
    require('reflect-metadata');
    const Schedule = require('../../dist/model/api/schedule/ScheduleApiModel').default;
    const info = programs => Schedule.prototype.getLiveAudioTrackInfo.call({
        getBroadcastingSchedule: async () => [{ channel: { id: 1 }, programs }],
    }, 1);
    for (const programs of [[], [{}], [{ audios: [] }]]) assert.deepEqual(await info(programs), { tracks: [], known: false });
    assert.deepEqual(await info([{ audioComponentType: 3 }]), { tracks: [], known: true });
    const dual = await info([{ audioComponentType: 2 }]);
    assert.equal(dual.known, true);
    assert.deepEqual(dual.tracks.map(track => track.track), ['main', 'sub']);
});
