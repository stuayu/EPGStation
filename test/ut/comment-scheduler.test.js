'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');
const source = fs.readFileSync(path.resolve(__dirname, '../../client/src/util/CommentScheduler.ts'), 'utf8');
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
const moduleObject = { exports: {} };
new Function('require', 'module', 'exports', outputText)(require, moduleObject, moduleObject.exports);
const { CommentScheduler } = moduleObject.exports;
const playing = { paused: false, waiting: false, stalled: false };
const paused = { ...playing, paused: true };
const item = id => ({ id });
const make = options => new CommentScheduler({ getId: c => c.id, ...options });

test('停止中は保留し、再開時に古いコメントを捨てる', () => {
    const s = make();
    s.enqueue(item('old'), 1000);
    s.tick(1000, paused);
    s.enqueue(item('new'), 5000);
    assert.deepEqual(s.tick(5000, paused), []);
    assert.deepEqual(s.tick(5000, playing), [item('new')]);
    assert.equal(s.getStats().expired, 1);
});
test('再開時に期限内でも溜まったコメントを一斉描画しない', () => {
    const s = make();
    s.tick(0, paused);
    s.enqueue(item(1), 1000);
    s.enqueue(item(2), 1100);
    assert.deepEqual(s.tick(1200, playing), [item(2)]);
    assert.equal(s.getStats().expired, 1);
});
test('期限は 4 秒超で切れ、境界は表示される', () => {
    const s = make();
    s.enqueue(item(1), 1000);
    s.enqueue(item(2), 1001);
    assert.deepEqual(s.tick(5001, playing), [item(2)]);
    assert.equal(s.getStats().expired, 1);
});
test('上限を超えると最も古い登録を破棄する', () => {
    const s = make({ maxQueue: 2 });
    s.enqueue(item(1), 300);
    s.enqueue(item(2), 200);
    s.enqueue(item(3), 100);
    assert.deepEqual(s.tick(300, playing), [item(3), item(2)]);
    assert.equal(s.getStats().expired, 1);
});
test('既定の上限 300 件を超えた登録は最初のコメントを期限切れとして捨てる', () => {
    const s = make();
    for (let id = 0; id <= 300; id++) s.enqueue(item(id), 100);
    assert.equal(s.getStats().queued, 300);
    assert.equal(s.getStats().expired, 1);
    const due = s.tick(100, playing);
    assert.equal(due.length, 300);
    assert.equal(due[0].id, 1);
    assert.equal(due[299].id, 300);
});
test('同一 ID を排除し reset でシーク後の再登録を許可する', () => {
    const s = make();
    assert.equal(s.enqueue(item(1), 100), true);
    assert.equal(s.enqueue(item(1), 100), false);
    s.reset();
    assert.equal(s.enqueue(item(1), 200), true);
    assert.deepEqual(s.tick(100, playing), []);
    assert.deepEqual(s.tick(200, playing), [item(1)]);
    assert.equal(s.getStats().duplicated, 1);
});
test('停止中の reset は待機分を捨て、新しい位置のコメントを通常どおり表示する', () => {
    const s = make();
    s.enqueue(item('old'), 100);
    s.tick(100, paused);
    s.reset();
    s.enqueue(item('new1'), 200);
    s.enqueue(item('new2'), 200);
    assert.deepEqual(s.tick(200, playing), [item('new1'), item('new2')]);
    assert.equal(s.getStats().expired, 1);
});
test('統計は受信、ミュート、描画成否と保留数を区別する', () => {
    const s = make({ isMuted: c => c.id === 'mute' });
    s.enqueue(item('mute'), 0);
    s.enqueue(item('ok'), 0);
    s.enqueue(item('fail'), 0);
    s.enqueue(item('later'), 200);
    assert.deepEqual(s.tick(100, playing), [item('ok'), item('fail')]);
    s.recordResult(true);
    s.recordResult(false);
    assert.deepEqual(s.getStats(), { received: 4, rendered: 1, muted: 1, duplicated: 0, queued: 1, expired: 0, failed: 1 });
});
test('waiting と stalled の各状態でも保留する', () => {
    for (const flag of ['waiting', 'stalled']) {
        const s = make();
        s.enqueue(item(1), 0);
        assert.deepEqual(s.tick(0, { ...playing, [flag]: true }), []);
        assert.deepEqual(s.tick(1, playing), [item(1)]);
    }
});
test('時計を注入して時刻を省略でき、ID のないコメントは重複扱いしない', () => {
    let now = 123;
    const s = new CommentScheduler({ now: () => now });
    s.enqueue({ text: 'a' });
    s.enqueue({ text: 'a' });
    assert.deepEqual(s.tick(122, playing), []);
    now = 123;
    assert.deepEqual(s.tick(now, playing), [{ text: 'a' }, { text: 'a' }]);
    assert.equal(s.getStats().duplicated, 0);
});
test('保留中のミュート設定変更を描画直前に反映する', () => {
    let muted = false;
    const s = make({ isMuted: () => muted });
    s.enqueue(item(1), 100);
    muted = true;
    assert.deepEqual(s.tick(100, playing), []);
    assert.equal(s.getStats().muted, 1);
});
