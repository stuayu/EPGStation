'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { createRequire } = require('node:module');
const clientRequire = createRequire(path.resolve(__dirname, '../../client/package.json'));
const ts = clientRequire('typescript');
const source = fs.readFileSync(path.resolve(__dirname, '../../client/src/components/video/native/NativeStallWatchdog.ts'), 'utf8');
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } });
const loaded = { exports: {} };
new Function('require', 'module', 'exports', outputText)(clientRequire, loaded, loaded.exports);
const NativeStallWatchdog = loaded.exports.default;
const { isSuspendedGap, NATIVE_STALL_SUSPEND_GAP_MS } = loaded.exports;

/** 再生中で位置が止まっている観測値 */
const stuck = (now, position = 5) => ({ now, position, buffering: false, watching: true });

test('位置が進んでいる間は読み直さない', () => {
    const dog = new NativeStallWatchdog();
    dog.arm(0);
    for (let t = 0; t <= 60000; t += 1000) {
        const action = dog.observe({ now: t, position: t / 1000, buffering: false, watching: true });
        assert.deepEqual(action, { kind: 'none' });
    }
    assert.equal(dog.attempts, 0);
});

test('位置が 10 秒止まると 1 回目を読み直し、以降は 20 秒・40 秒の停止で読み直す', () => {
    const dog = new NativeStallWatchdog();
    dog.arm(0);
    assert.deepEqual(dog.observe(stuck(0)), { kind: 'none' });
    assert.deepEqual(dog.observe(stuck(9999)), { kind: 'none' });
    assert.deepEqual(dog.observe(stuck(10000)), { kind: 'recover', attempt: 1 });
    // 読み直し後は仕切り直し。20 秒止まるまで何もしない
    assert.deepEqual(dog.observe(stuck(19999)), { kind: 'none' });
    assert.deepEqual(dog.observe(stuck(20000)), { kind: 'none' });
    assert.deepEqual(dog.observe(stuck(30000)), { kind: 'recover', attempt: 2 });
    assert.deepEqual(dog.observe(stuck(69999)), { kind: 'none' });
    assert.deepEqual(dog.observe(stuck(70000)), { kind: 'recover', attempt: 3 });
});

test('3 回読み直しても止まったままなら、次の 40 秒で give-up し、以後は何もしない', () => {
    const dog = new NativeStallWatchdog();
    dog.arm(0);
    dog.observe(stuck(10000));
    dog.observe(stuck(30000));
    dog.observe(stuck(70000));
    assert.equal(dog.attempts, 3);
    assert.deepEqual(dog.observe(stuck(109999)), { kind: 'none' });
    assert.deepEqual(dog.observe(stuck(110000)), { kind: 'give-up' });
    assert.deepEqual(dog.observe(stuck(200000)), { kind: 'none' });
});

test('buffering が 10 秒続いたら位置が動いていても読み直す', () => {
    const dog = new NativeStallWatchdog();
    dog.arm(0);
    dog.observe({ now: 1000, position: 1, buffering: false, watching: true });
    dog.observe({ now: 5000, position: 5, buffering: false, watching: true });
    // 5 秒から buffering が始まり、15 秒で 10 秒になる
    assert.deepEqual(dog.observe({ now: 5000, position: 5, buffering: true, watching: true }), { kind: 'none' });
    assert.deepEqual(dog.observe({ now: 14999, position: 5, buffering: true, watching: true }), { kind: 'none' });
    assert.deepEqual(dog.observe({ now: 15000, position: 5, buffering: true, watching: true }), { kind: 'recover', attempt: 1 });
});

test('buffering が途中で解除されたら buffering の計測は止まる', () => {
    const dog = new NativeStallWatchdog();
    dog.arm(0);
    dog.observe({ now: 0, position: 1, buffering: true, watching: true });
    dog.observe({ now: 8000, position: 1, buffering: false, watching: true });
    dog.observe({ now: 9000, position: 1, buffering: true, watching: true });
    // 17 秒で位置が動いたので進行は 17 秒から数える。buffering は 9 秒から数え直すが 10 秒には届かない
    assert.deepEqual(dog.observe({ now: 17000, position: 2, buffering: true, watching: true }), { kind: 'none' });
    assert.deepEqual(dog.observe({ now: 18000, position: 2, buffering: true, watching: true }), { kind: 'none' });
    assert.equal(dog.attempts, 0);
});

test('一時停止中・非監視中は停止として数えず、再開時に計測を仕切り直す', () => {
    const dog = new NativeStallWatchdog();
    dog.arm(0);
    dog.observe({ now: 0, position: 5, buffering: false, watching: true });
    for (let t = 1000; t <= 60000; t += 1000) {
        assert.deepEqual(dog.observe({ now: t, position: 5, buffering: false, watching: false }), { kind: 'none' });
    }
    // 再開直後は位置の基準を取り直すので、すぐには読み直さない
    assert.deepEqual(dog.observe({ now: 60000, position: 5, buffering: false, watching: true }), { kind: 'none' });
    assert.deepEqual(dog.observe({ now: 69999, position: 5, buffering: false, watching: true }), { kind: 'none' });
    assert.deepEqual(dog.observe({ now: 70000, position: 5, buffering: false, watching: true }), { kind: 'recover', attempt: 1 });
});

test('位置がまだ届いていなくても、読み込み開始から止まり続ければ読み直す', () => {
    const dog = new NativeStallWatchdog();
    dog.arm(0);
    assert.deepEqual(dog.observe({ now: 9000, position: null, buffering: true, watching: true }), { kind: 'none' });
    assert.deepEqual(dog.observe({ now: 10000, position: null, buffering: true, watching: true }), { kind: 'recover', attempt: 1 });
});

test('位置が進み始めたら読み直し回数を 0 へ戻す', () => {
    const dog = new NativeStallWatchdog();
    dog.arm(0);
    dog.observe(stuck(10000));
    assert.equal(dog.attempts, 1);
    dog.observe({ now: 10500, position: 5, buffering: false, watching: true });
    dog.observe({ now: 11000, position: 6, buffering: false, watching: true });
    assert.equal(dog.attempts, 0);
    // 回数が戻ったので、次の停止は 10 秒で読み直す
    assert.deepEqual(dog.observe(stuck(21000, 6)), { kind: 'recover', attempt: 1 });
});

test('reset は回数と give-up の状態も戻す', () => {
    const dog = new NativeStallWatchdog();
    dog.arm(0);
    dog.observe(stuck(10000));
    dog.observe(stuck(30000));
    dog.observe(stuck(70000));
    dog.observe(stuck(110000));
    dog.reset(200000);
    assert.equal(dog.attempts, 0);
    assert.deepEqual(dog.observe(stuck(209999)), { kind: 'none' });
    assert.deepEqual(dog.observe(stuck(210000)), { kind: 'recover', attempt: 1 });
});

test('読み直しの間隔は引数で差し替えられる', () => {
    const dog = new NativeStallWatchdog([1000]);
    dog.arm(0);
    assert.deepEqual(dog.observe(stuck(1000)), { kind: 'recover', attempt: 1 });
    assert.deepEqual(dog.observe(stuck(2000)), { kind: 'give-up' });
});

test('確認の間隔が空きすぎたとき (JS が止まっていた) だけ、仕切り直しの対象にする', () => {
    assert.equal(isSuspendedGap(null, 100000), false);
    assert.equal(isSuspendedGap(1000, 2000), false);
    assert.equal(isSuspendedGap(1000, 1000 + NATIVE_STALL_SUSPEND_GAP_MS), false);
    assert.equal(isSuspendedGap(1000, 1000 + NATIVE_STALL_SUSPEND_GAP_MS + 1), true);
    assert.equal(isSuspendedGap(0, 60000), true);
});

test('復帰直後を仕切り直せば、止まっていた間の時間では読み直さない (arm で計測を戻す)', () => {
    const dog = new NativeStallWatchdog();
    dog.arm(0);
    assert.deepEqual(dog.observe(stuck(1000, 5)), { kind: 'none' });
    // 60 秒止まっていた (背景) → 復帰時に arm で仕切り直す。直後の確認で読み直さない
    dog.arm(61000);
    assert.deepEqual(dog.observe(stuck(61000, 5)), { kind: 'none' });
    assert.deepEqual(dog.observe(stuck(62000, 6)), { kind: 'none' });
    assert.equal(dog.attempts, 0);
});
