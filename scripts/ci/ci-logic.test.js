'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { detectChanges, parsePaths } = require('./detect-changes');
const { evaluateGate } = require('./gate');

test('共有 API や lockfile、workflow、scripts は全対象', () => {
    for (const file of ['api.yml', 'api.d.ts', 'client/package-lock.json', '.github/workflows/ci.yml', 'scripts/foo.js']) {
        assert.deepEqual(detectChanges([file]), { web: true, android: true, ios: true, sidecar: true, docker: true });
    }
});
test('クライアントの変更は Web とそれを利用するアプリと Docker に波及する', () => {
    assert.deepEqual(detectChanges(['client/src/main.ts']), { web: true, android: true, ios: true, sidecar: false, docker: true });
});
test('クライアントが直接 import する src の変更は Web とアプリにも波及する', () => {
    for (const file of ['src/util/DateUtil.ts', 'src/model/Foo.ts']) {
        assert.deepEqual(detectChanges([file]), { web: true, android: true, ios: true, sidecar: false, docker: true });
    }
    assert.deepEqual(detectChanges(['src/index.ts']), { web: true, android: false, ios: false, sidecar: false, docker: true });
});
test('固有ディレクトリの変更を対応する対象に限定する', () => {
    assert.deepEqual(detectChanges(['mobile/android/app/src/Main.kt']), { web: false, android: true, ios: false, sidecar: false, docker: false });
    assert.deepEqual(detectChanges(['mobile/ios/App.swift', 'dlna-sidecar/app.py']), { web: false, android: false, ios: true, sidecar: true, docker: true });
});
test('不明な変更は安全側ですべて実行し、文書だけなら不要', () => {
    assert.ok(Object.values(detectChanges(['unknown.file'])).every(Boolean));
    assert.ok(Object.values(detectChanges(['doc/example.md'])).every(value => !value));
});
test('NUL 区切りのファイル名をそのまま扱う', () => {
    assert.deepEqual(parsePaths('a b\0line\nb\0'), ['a b', 'line\nb']);
});
test('必須ジョブの成功と任意ジョブの意図した省略だけを許可する', () => {
    const expected = { changes: 'required', web: 'optional-skip' };
    assert.deepEqual(evaluateGate({ changes: { result: 'success' }, web: { result: 'skipped' } }, expected), []);
    for (const result of ['skipped', 'failure', 'cancelled']) {
        assert.notEqual(evaluateGate({ changes: { result }, web: { result: 'success' } }, expected).length, 0);
    }
    assert.notEqual(evaluateGate({ changes: { result: 'success' }, web: { result: 'failure' } }, expected).length, 0);
    assert.notEqual(evaluateGate({ changes: { result: 'success' } }, expected).length, 0);
    assert.notEqual(evaluateGate({ changes: { result: 'success' } }, { changes: 'unknown' }).length, 0);
});
