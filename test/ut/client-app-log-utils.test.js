'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const test = require('node:test');

const clientRequire = createRequire(path.resolve(__dirname, '../../client/package.json'));
const ts = clientRequire('typescript');
const source = fs.readFileSync(path.resolve(__dirname, '../../client/src/platform/appLogUtils.ts'), 'utf8');
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } });
const loaded = { exports: {} };
new Function('require', 'module', 'exports', outputText)(clientRequire, loaded, loaded.exports);
const { AppLogBuffer, buildLogCopyText, filterLogs, formatLogLine, listLogCategories, mergeLogs, normalizeLogEntry, redactLogText, stringifyConsoleArgs, APP_LOG_MESSAGE_MAX } = loaded.exports;

const entry = (time, category, level, message, source = 'native') => ({ time, source, category, level, message });

test('秘密になりうる値を伏せる (Cookie・Authorization・secret・URL のトークン・Bearer)', () => {
    assert.equal(redactLogText('Cookie: epgs_gw=abc123; other=1'), 'Cookie: ***');
    assert.equal(redactLogText('x-epgs-gateway-secret: deadbeef'), 'x-epgs-gateway-secret: ***');
    assert.equal(redactLogText('Authorization: Bearer abc.def'), 'Authorization: ***');
    assert.equal(redactLogText('GET /api?token=abc&x=1'), 'GET /api?token=***&x=1');
    assert.equal(redactLogText('use bearer abc.def-ghi now'), 'use bearer *** now');
    assert.equal(redactLogText('begin GET /streamfiles/stream0v.m3u8 agent=AVPlayer'), 'begin GET /streamfiles/stream0v.m3u8 agent=AVPlayer');
});

test('ログの整形: 時刻・レベル・出所・分類・本文を 1 行にする', () => {
    const d = new Date(2026, 11, 5, 9, 20, 37, 5);
    assert.equal(formatLogLine(entry(d.getTime(), 'hls', 'warn', 'pending x', 'native')), '09:20:37.005 W [N:hls] pending x');
    assert.equal(formatLogLine(entry(d.getTime(), 'console', 'error', 'boom', 'js')), '09:20:37.005 E [J:console] boom');
});

test('ネイティブの戻り値は形式を確かめ、秘密を伏せて長さを切り詰める', () => {
    assert.equal(normalizeLogEntry(null, 'native'), null);
    assert.equal(normalizeLogEntry({ time: 'x', message: 'm' }, 'native'), null);
    assert.equal(normalizeLogEntry({ time: 1 }, 'native'), null);
    const ok = normalizeLogEntry({ time: 1, message: 'cookie: abc', level: 'weird' }, 'native');
    assert.deepEqual(ok, { time: 1, source: 'native', category: 'app', level: 'info', message: 'cookie: ***' });
    const long = normalizeLogEntry({ time: 1, message: 'a'.repeat(APP_LOG_MESSAGE_MAX + 50) }, 'native');
    assert.equal(long.message.length, APP_LOG_MESSAGE_MAX);
});

test('複数の出所を時刻順に並べ、同時刻は引数の順を保つ', () => {
    const merged = mergeLogs([entry(3, 'a', 'info', 'n3'), entry(1, 'a', 'info', 'n1')], [entry(2, 'b', 'info', 'j2', 'js'), entry(3, 'b', 'info', 'j3', 'js')]);
    assert.deepEqual(merged.map(e => e.message), ['n1', 'j2', 'n3', 'j3']);
});

test('絞り込み: 分類・警告以上・文字列 (大文字小文字を区別しない)', () => {
    const all = [entry(1, 'hls', 'info', 'begin GET /a'), entry(2, 'hls', 'warn', 'pending /a'), entry(3, 'player', 'error', 'Failed Item')];
    assert.equal(filterLogs(all, { category: 'all', onlyProblems: false, text: '' }).length, 3);
    assert.deepEqual(filterLogs(all, { category: 'hls', onlyProblems: false, text: '' }).map(e => e.time), [1, 2]);
    assert.deepEqual(filterLogs(all, { category: 'all', onlyProblems: true, text: '' }).map(e => e.time), [2, 3]);
    assert.deepEqual(filterLogs(all, { category: 'all', onlyProblems: false, text: 'FAILED' }).map(e => e.time), [3]);
});

test('分類の一覧は出現数の多い順', () => {
    assert.deepEqual(listLogCategories([entry(1, 'b', 'info', ''), entry(2, 'a', 'info', ''), entry(3, 'a', 'info', '')]), ['a', 'b']);
});

test('コピー本文は、先頭に作成時刻・端末情報・行数を付け、ヘッダーの秘密も伏せる', () => {
    const text = buildLogCopyText([entry(1, 'hls', 'info', 'm')], ['app: 1.0', 'Cookie: epgs_gw=zzz'], Date.UTC(2026, 11, 5, 0, 0, 0));
    const lines = text.split('\n');
    assert.equal(lines[0], 'EPGStation アプリログ');
    assert.equal(lines[1], '作成: 2026-12-05T00:00:00.000Z');
    assert.ok(lines.includes('app: 1.0'));
    assert.ok(!text.includes('zzz'));
    assert.ok(lines.includes('行数: 1'));
});

test('リングバッファは容量を超えると古い行から捨て、秘密を伏せる', () => {
    const buffer = new AppLogBuffer(3);
    for (let i = 0; i < 5; i++) buffer.add('info', 'c', `m${i} token=secret`, i);
    const snap = buffer.snapshot();
    assert.deepEqual(snap.map(e => e.time), [2, 3, 4]);
    assert.ok(snap.every(e => !e.message.includes('secret') || e.message.endsWith('token=***')));
    buffer.clear();
    assert.equal(buffer.snapshot().length, 0);
});

test('console の引数: 文字列・Error・オブジェクトを 1 本にする', () => {
    assert.equal(stringifyConsoleArgs(['a', { x: 1 }, 2]), 'a {"x":1} 2');
    assert.match(stringifyConsoleArgs([new Error('bad')]), /^Error: bad/);
    const circular = {};
    circular.self = circular;
    assert.equal(stringifyConsoleArgs([circular]), '[object Object]');
});
