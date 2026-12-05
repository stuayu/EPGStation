'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const test = require('node:test');

const clientRequire = createRequire(path.resolve(__dirname, '../../client/package.json'));
const ts = clientRequire('typescript');
const source = fs.readFileSync(path.resolve(__dirname, '../../client/src/util/ImportWatchUtil.ts'), 'utf8');
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } });
const loaded = { exports: {} };
new Function('require', 'module', 'exports', outputText)(clientRequire, loaded, loaded.exports);
const { describeImportStatus, formatRelativeTime, formatDurationSec, summarizeLastScan, describeImportDir, normalizeImportDirRows } = loaded.exports;

const NOW = 1_000_000_000_000;
const status = overrides => ({
    enabled: true,
    scanning: false,
    lastScanFinishedAt: NOW - 120_000,
    lastScanDurationMs: 1500,
    lastScanImported: 0,
    lastScanFailed: 0,
    lastScanMarkedMissing: 0,
    lastScanMarkedDetached: 0,
    lastScanRestored: 0,
    lastScanDeleted: 0,
    lastScanError: null,
    nextScanAt: NOW + 60_000,
    ...overrides,
});

test('状態の表示: 正常・ファイルなし・設定から外れた', () => {
    assert.equal(describeImportStatus(null).label, '正常');
    assert.equal(describeImportStatus('missing').label, 'ファイルなし');
    assert.equal(describeImportStatus('missing').color, 'warning');
    assert.equal(describeImportStatus('detached').label, '設定から外れた');
});

test('相対時刻: 過去・未来・未実施', () => {
    assert.equal(formatRelativeTime(null, NOW), '未実施');
    assert.equal(formatRelativeTime(NOW - 2000, NOW), 'たった今');
    assert.equal(formatRelativeTime(NOW - 30_000, NOW), '30 秒前');
    assert.equal(formatRelativeTime(NOW - 180_000, NOW), '3 分前');
    assert.equal(formatRelativeTime(NOW - 7200_000, NOW), '2 時間前');
    assert.equal(formatRelativeTime(NOW - 3 * 86400_000, NOW), '3 日前');
    assert.equal(formatRelativeTime(NOW + 90_000, NOW), '2 分後');
});

test('猶予の表示: 秒・分・時間・日', () => {
    assert.equal(formatDurationSec(0), 'すぐ');
    assert.equal(formatDurationSec(30), '30 秒');
    assert.equal(formatDurationSec(600), '10 分');
    assert.equal(formatDurationSec(3600), '1 時間');
    assert.equal(formatDurationSec(5400), '1.5 時間');
    assert.equal(formatDurationSec(2 * 86400), '2 日');
});

test('直近の走査の要約: 変化のある項目だけを並べ、走査中・未実施・エラーも示す', () => {
    assert.equal(summarizeLastScan(status({ scanning: true }), NOW), '走査中…');
    assert.equal(summarizeLastScan(status({ lastScanFinishedAt: null }), NOW), 'まだ走査していません');
    assert.equal(summarizeLastScan(status({ lastScanFinishedAt: null, enabled: false }), NOW), '自動監視は無効です (手動で再走査できます)');
    assert.equal(summarizeLastScan(status({}), NOW), '2 分前に走査: 変化なし (1.5 秒)');
    assert.equal(
        summarizeLastScan(status({ lastScanImported: 3, lastScanMarkedMissing: 1, lastScanDeleted: 2 }), NOW),
        '2 分前に走査: 取り込み 3 件、ファイルなし 1 件、登録を削除 2 件 (1.5 秒)',
    );
    assert.match(summarizeLastScan(status({ lastScanError: 'boom' }), NOW), /エラー: boom$/);
});

test('フォルダーの状態チップ: アクセス不可・変更通知・ファイルなし', () => {
    const ok = describeImportDir({ accessible: true, watching: true, trackedCount: 5, missingCount: 0 }, true);
    assert.deepEqual(ok.map(c => c.text), ['アクセスできる', '変更通知で監視中', '取り込み済み 5 件']);
    const poll = describeImportDir({ accessible: true, watching: false, trackedCount: 0, missingCount: 2 }, true);
    assert.deepEqual(poll.map(c => c.text), ['アクセスできる', '定期走査のみ', '取り込み済み 0 件', 'ファイルなし 2 件']);
    const down = describeImportDir({ accessible: false, watching: false, trackedCount: 1, missingCount: 0 }, false);
    assert.equal(down[0].color, 'error');
    assert.equal(down.some(c => c.text === '定期走査のみ'), false);
});

test('フォルダーの編集内容: 空の行を除き、前後の空白を取る', () => {
    assert.deepEqual(normalizeImportDirRows([{ name: ' a ', path: ' /x ' }, { name: '', path: '' }, { name: 'b', path: '' }]), [
        { name: 'a', path: '/x' },
        { name: 'b', path: '' },
    ]);
});
