'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { createRequire } = require('node:module');

const clientRequire = createRequire(path.resolve(__dirname, '../../client/package.json'));
const ts = clientRequire('typescript');

/** TS ソースを CommonJS として評価する。型だけの import は transpile で消える */
const loadTs = relativePath => {
    const source = fs.readFileSync(path.resolve(__dirname, '../../client/src', relativePath), 'utf8');
    const { outputText } = ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    });
    const loaded = { exports: {} };
    new Function('require', 'module', 'exports', outputText)(clientRequire, loaded, loaded.exports);
    return loaded.exports;
};

const U = loadTs('util/SeriesMaintenanceUtil.ts').default;
const fmt = ms => `F(${ms})`;

test('件数: null / undefined / NaN は 0 にせず「—」、0 はそのまま 0', () => {
    assert.equal(U.formatCount(null), '—');
    assert.equal(U.formatCount(undefined), '—');
    assert.equal(U.formatCount(Number.NaN), '—');
    assert.equal(U.formatCount(0), '0');
    assert.equal(U.formatCount(12), '12');
});

test('進捗率: total が 0 / null / 負数でも除算せず 0、上限 100', () => {
    assert.equal(U.progressPercent(5, 0), 0);
    assert.equal(U.progressPercent(5, null), 0);
    assert.equal(U.progressPercent(5, undefined), 0);
    assert.equal(U.progressPercent(5, -3), 0);
    assert.equal(U.progressPercent(null, 10), 0);
    assert.equal(U.progressPercent(1, 4), 25);
    assert.equal(U.progressPercent(3, 3), 100);
    assert.equal(U.progressPercent(9, 3), 100);
});

test('進捗の表記: 対象が不明なら「—」', () => {
    assert.equal(U.progressText(2, 10), '2 / 10');
    assert.equal(U.progressText(null, null), '— / —');
    assert.equal(U.progressText(0, 0), '0 / 0');
});

test('状態: 表示文言と色。未知の値は「不明」、未設定は「—」', () => {
    assert.equal(U.stateText('running'), '実行中');
    assert.equal(U.stateText('completed'), '完了');
    assert.equal(U.stateText('canceled'), 'キャンセル済み');
    assert.equal(U.stateText('failed'), '失敗');
    assert.equal(U.stateText('idle'), '未実行');
    assert.equal(U.stateText('weird'), '不明');
    assert.equal(U.stateText(null), '—');
    assert.equal(U.stateColor('running'), 'primary');
    assert.equal(U.stateColor('completed'), 'success');
    assert.equal(U.stateColor('canceled'), 'warning');
    assert.equal(U.stateColor('failed'), 'error');
    assert.equal(U.stateColor('idle'), undefined);
    assert.equal(U.stateColor('weird'), undefined);
});

test('対象範囲の表示: 未実行 (null) は「—」', () => {
    assert.equal(U.scopeText('all'), '欠けた情報のある録画すべて');
    assert.equal(U.scopeText('series'), 'シリーズ指定');
    assert.equal(U.scopeText('recorded'), '録画指定');
    assert.equal(U.scopeText(null), '—');
});

test('修復の件数: 判定不能・一時失敗・手動ロック除外を出し、欠けた値は「—」', () => {
    const items = U.countItems('repair', { succeeded: 4, noData: 0, transientFailed: null, manualLocked: 2, excluded: 1, throttled: 0 });
    const byLabel = Object.fromEntries(items.map(i => [i.label, i]));
    assert.equal(byLabel['補完成功'].value, '4');
    assert.equal(byLabel['判定不能'].value, '0');
    assert.match(byLabel['判定不能'].hint, /期限後に再確認/);
    assert.equal(byLabel['一時失敗'].value, '—');
    assert.equal(byLabel['手動ロック除外'].value, '2');
    assert.equal(byLabel['対象外'].value, '1');
    // 修復には保存先オフラインの件数は無い
    assert.equal(items.some(i => i.label === '保存先オフライン'), false);
});

test('検査の件数: 保存先オフラインと解析失敗を出す', () => {
    const items = U.countItems('quality', { inspected: 7, skipped: 3, transientFailed: 1, storageOffline: 2, analysisFailed: 0, excluded: null, throttled: 0 });
    const byLabel = Object.fromEntries(items.map(i => [i.label, i]));
    assert.equal(byLabel['検査済み'].value, '7');
    assert.equal(byLabel['変化なし'].value, '3');
    assert.equal(byLabel['保存先オフライン'].value, '2');
    assert.equal(byLabel['解析失敗'].value, '0');
    assert.equal(byLabel['対象外'].value, '—');
    assert.equal(items.some(i => i.label === '判定不能'), false);
});

test('最終実行・次回実行: null は「—」、次回の null は定期実行の無効、過ぎていれば「まもなく」', () => {
    assert.equal(U.lastRunText(null, fmt), '—');
    assert.equal(U.lastRunText(1000, fmt), 'F(1000)');
    assert.equal(U.nextRunText(null, 0, fmt), '定期実行は無効');
    assert.equal(U.nextRunText(500, 1000, fmt), 'まもなく');
    assert.equal(U.nextRunText(1000, 1000, fmt), 'まもなく');
    assert.equal(U.nextRunText(2000, 1000, fmt), 'F(2000)');
});

test('開始・キャンセルのエラー: 409 は他ジョブ、404 は設定キー名つき、400 / 403 / その他', () => {
    assert.match(U.startErrorText('repair', 409), /他の保守ジョブ/);
    assert.match(U.startErrorText('quality', 409), /他の保守ジョブ/);
    assert.equal(U.startErrorText('repair', 404), 'この機能は無効です (設定 seriesRepair を確認してください)');
    assert.equal(U.startErrorText('quality', 404), 'この機能は無効です (設定 seriesQualityInspection を確認してください)');
    assert.equal(U.startErrorText('repair', 400), '対象の指定が不正です');
    assert.equal(U.startErrorText('repair', 403), '管理者権限が必要です');
    assert.equal(U.startErrorText('repair', 500), '操作に失敗しました');
    assert.equal(U.startErrorText('quality', undefined), '操作に失敗しました');
});

test('他ジョブの実行判定: 修復は検査・バックフィル・コメント修復を見る。検査は修復を見る', () => {
    const none = { backfill: 'idle', commentRepair: false, repair: 'idle', quality: 'idle' };
    assert.equal(U.isOtherJobBusy('repair', none), false);
    assert.equal(U.isOtherJobBusy('repair', { ...none, backfill: 'running' }), true);
    assert.equal(U.isOtherJobBusy('repair', { ...none, commentRepair: true }), true);
    assert.equal(U.isOtherJobBusy('repair', { ...none, quality: 'running' }), true);
    // 自分自身の実行は「他」ではない
    assert.equal(U.isOtherJobBusy('repair', { ...none, repair: 'running' }), false);
    assert.equal(U.isOtherJobBusy('quality', { ...none, repair: 'running' }), true);
    assert.equal(U.isOtherJobBusy('quality', { ...none, quality: 'running' }), false);
    assert.equal(U.isOtherJobBusy('quality', { backfill: undefined, commentRepair: undefined, repair: undefined, quality: undefined }), false);
});

test('二重開始防止: 実行中・送信中・他ジョブ・機能無効では開始できない', () => {
    const base = { state: 'completed', starting: false, otherBusy: false, disabled: false };
    assert.equal(U.canStart(base), true);
    assert.equal(U.canStart({ ...base, state: 'running' }), false);
    assert.equal(U.canStart({ ...base, state: null }), true);
    assert.equal(U.canStart({ ...base, starting: true }), false);
    assert.equal(U.canStart({ ...base, otherBusy: true }), false);
    assert.equal(U.canStart({ ...base, disabled: true }), false);
});

test('キャンセルは実行中だけ押せる', () => {
    assert.equal(U.canCancel('running'), true);
    assert.equal(U.canCancel('completed'), false);
    assert.equal(U.canCancel(null), false);
});

test('開始の通知文', () => {
    assert.equal(U.startedMessage('repair'), '不足情報の再取得を開始しました');
    assert.equal(U.startedMessage('quality'), '品質情報の再検査を開始しました');
});

test('新規の管理画面・API に v-html が無く、API のパスが仕様どおり', () => {
    const panel = fs.readFileSync(path.resolve(__dirname, '../../client/src/components/series/SeriesMaintenanceJobPanel.vue'), 'utf8');
    const detail = fs.readFileSync(path.resolve(__dirname, '../../client/src/views/SeriesDetail.vue'), 'utf8');
    const system = fs.readFileSync(path.resolve(__dirname, '../../client/src/views/SystemSetting.vue'), 'utf8');
    assert.equal(panel.includes('v-html'), false);
    assert.equal(detail.includes('v-html'), false);
    assert.equal(system.includes('v-html'), false);

    const api = fs.readFileSync(path.resolve(__dirname, '../../client/src/model/api/series/SeriesApiModel.ts'), 'utf8');
    for (const p of ['/series/repair/status', "'/series/repair'", '/series/repair/cancel', '/series/quality-inspection/status', '/series/quality-inspection/cancel']) {
        assert.ok(api.includes(p), p);
    }
});
