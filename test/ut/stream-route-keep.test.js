const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// 直接配信 (レスポンスへ stream を pipe する) ルートは、StreamBaseModel の停止タイマー (15 秒) を
// サーバ側で keep し続けないと配信が途中で切れる。HLS はクライアントが keep API を呼ぶので対象外。
// 実例: ライブのオリジナル (MPEG-2) が keep を持たず、再生開始から 15 秒で必ず止まっていた。
const root = path.join(__dirname, '../../src/model/service/api/streams');

test('ライブ・録画の直接配信ルートはすべて keep を呼ぶ', () => {
    const missing = [];
    for (const scope of ['live/{channelId}', 'recorded/{videoFileId}']) {
        const dir = path.join(root, scope);
        for (const file of fs.readdirSync(dir)) {
            if (!file.endsWith('.ts') || file === 'hls.ts' || file === 'playback-options.ts') continue;
            const source = fs.readFileSync(path.join(dir, file), 'utf8');
            if (source.includes('.pipe(res)') && /DirectStreamKeep/u.test(source) === false) missing.push(scope + '/' + file);
        }
    }
    assert.deepEqual(missing, []);
});

test('レスポンス切断がストリーム起動より先でも、起動後に一度だけ停止する', async () => {
    const DirectStreamKeep = require('../../dist/model/service/stream/util/DirectStreamKeep').default;
    let stops = 0;
    const keep = new DirectStreamKeep({
        keep() { assert.fail('keep must not run after the response closed'); },
        async stop(streamId, isForce, reason) {
            assert.equal(streamId, 29);
            assert.equal(isForce, true);
            assert.equal(reason, 'client-close');
            stops++;
        },
    });

    // ストリーム ID はまだ無いので、この時点では停止しない
    await keep.closeSafely();
    assert.equal(keep.isClosed, true);
    assert.equal(stops, 0);
    assert.equal(await keep.start(29), false);
    assert.equal(stops, 1);
    await keep.closeSafely();
    assert.equal(stops, 1);
});

test('keep timer は close 時に解除し、非同期 stop rejection を扱う', async t => {
    const DirectStreamKeep = require('../../dist/model/service/stream/util/DirectStreamKeep').default;
    let timerCallback;
    let cleared = 0;
    let keepCalls = 0;
    let stopCalls = 0;
    const reported = [];
    t.mock.method(globalThis, 'setInterval', callback => {
        timerCallback = callback;
        return 123;
    });
    t.mock.method(globalThis, 'clearInterval', timer => {
        assert.equal(timer, 123);
        cleared++;
    });

    const lifecycle = new DirectStreamKeep({
        keep() { keepCalls++; },
        async stop() {
            stopCalls++;
            throw new Error('stop rejected');
        },
    }, error => { reported.push(error); });
    assert.equal(await lifecycle.start(31), true);
    timerCallback();
    assert.equal(keepCalls, 1);
    await lifecycle.closeSafely();
    await lifecycle.closeSafely();

    assert.equal(cleared, 1);
    assert.equal(stopCalls, 1);
    assert.equal(reported.length, 1);
    assert.match(reported[0].message, /stop rejected/);
});

test('keep が同期例外を投げたら timer を解除し、停止は一度だけ行う', async t => {
    const DirectStreamKeep = require('../../dist/model/service/stream/util/DirectStreamKeep').default;
    let timerCallback;
    let cleared = 0;
    let stopCalls = 0;
    const reported = [];
    t.mock.method(globalThis, 'setInterval', callback => {
        timerCallback = callback;
        return 124;
    });
    t.mock.method(globalThis, 'clearInterval', () => { cleared++; });

    const lifecycle = new DirectStreamKeep({
        keep() { throw new Error('keep failed'); },
        async stop() { stopCalls++; },
    }, error => { reported.push(error); });
    assert.equal(await lifecycle.start(32), true);
    timerCallback();
    assert.equal(cleared, 1);
    assert.equal(reported.length, 1);
    assert.match(reported[0].message, /keep failed/);

    await lifecycle.closeSafely();
    assert.equal(stopCalls, 1);
});
