'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { createRequire } = require('node:module');
const clientRequire = createRequire(path.resolve(__dirname, '../../client/package.json'));
const ts = clientRequire('typescript');
const source = fs.readFileSync(path.resolve(__dirname, '../../client/src/util/NativeCommentClock.ts'), 'utf8');
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } });
const loaded = { exports: {} };
new Function('require', 'module', 'exports', outputText)(clientRequire, loaded, loaded.exports);
const { playbackClock, takeDueComments } = loaded.exports;

test('再生中だけ clock イベント間の再生位置を補間する', () => {
    assert.equal(playbackClock(10, 1000, true, 3500), 12.5);
    assert.equal(playbackClock(10, 1000, false, 3500), 10);
    assert.equal(playbackClock(10, 1000, true, 3500, 2), 15);
});

test('停止中は期限到来済みでも待機し、再開後に期限の順で取り出す', () => {
    const queue = [{ comment: 'a', due: 12 }, { comment: 'b', due: 15 }];
    assert.deepEqual(takeDueComments(queue, 13, false), { ready: [], pending: queue });
    assert.deepEqual(takeDueComments(queue, 13, true), { ready: ['a'], pending: [queue[1]] });
});
