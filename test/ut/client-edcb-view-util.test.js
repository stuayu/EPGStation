'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const { loadClientTs } = require('../support/clientTsLoader');

const util = loadClientTs(path.resolve(__dirname, '../../client/src/util/EdcbViewUtil.ts'));

// ローカル時刻で組み立てるため実行環境のタイムゾーンに依存しない
const at = (year, month, day, hour, minute) => new Date(year, month - 1, day, hour, minute, 0, 0).getTime();

// axios の例外に近い形のエラーを作る
const httpError = (status, message) => ({ response: { status, data: { code: status, message } } });

test('予約の取り込み状態の表示は 5 種類とも日本語のラベルと色を持つ', () => {
    assert.deepEqual(util.describeEdcbReserveStatus('importable'), {
        label: '取り込み可',
        color: 'success',
        hint: '手動予約として取り込めます',
    });
    assert.equal(util.describeEdcbReserveStatus('duplicate').label, '重複');
    assert.equal(util.describeEdcbReserveStatus('unknownChannel').label, '局が不明');
    assert.equal(util.describeEdcbReserveStatus('ended').label, '終了');
    assert.equal(util.describeEdcbReserveStatus('disabled').label, '無効');
});

test('未知の状態でも画面が壊れないようラベルへ元の値を出す', () => {
    const view = util.describeEdcbReserveStatus('mystery');
    assert.equal(view.label, 'mystery');
    assert.equal(view.color, 'default');
});

test('選べるのは importable だけ', () => {
    assert.equal(util.isEdcbReserveImportable('importable'), true);
    assert.equal(util.isEdcbReserveImportable('duplicate'), false);
    assert.equal(util.isEdcbReserveImportable('unknownChannel'), false);
    assert.equal(util.isEdcbReserveImportable('ended'), false);
    assert.equal(util.isEdcbReserveImportable('disabled'), false);
});

test('全選択の対象は一覧の順序のまま取り込み可の ID だけ', () => {
    const items = [
        { reserveId: 3, status: 'importable' },
        { reserveId: 1, status: 'duplicate' },
        { reserveId: 9, status: 'importable' },
        { reserveId: 2, status: 'ended' },
    ];
    assert.deepEqual(util.collectImportableReserveIds(items), [3, 9]);
    assert.deepEqual(util.collectImportableReserveIds([]), []);
});

test('未設定 (503 / EdcbIsNotConfigured) は設定案内の種類へ振り分ける', () => {
    const byStatus = util.describeEdcbApiError(httpError(503, 'EdcbIsNotConfigured'));
    assert.equal(byStatus.kind, 'unconfigured');
    assert.match(byStatus.message, /edcb\.url/);
    assert.equal(byStatus.detail, 'EdcbIsNotConfigured');

    const byMessage = util.describeEdcbApiError(new Error('EdcbIsNotConfigured'));
    assert.equal(byMessage.kind, 'unconfigured');
});

test('URL 不正は未設定と別の文言を出す', () => {
    const view = util.describeEdcbApiError(httpError(503, 'EdcbUrlIsInvalid'));
    assert.equal(view.kind, 'invalidUrl');
    assert.match(view.message, /http \/ https/);
});

test('通信失敗 (502 / EdcbRequestFailed / ページング途中打ち切り) は再試行の案内へ振り分ける', () => {
    assert.equal(util.describeEdcbApiError(httpError(502, 'EdcbRequestFailed: socket hang up')).kind, 'requestFailed');
    assert.equal(util.describeEdcbApiError(new Error('EdcbRequestFailed: timeout')).kind, 'requestFailed');
    assert.equal(util.describeEdcbApiError(new Error('EdcbRecInfoPaginationIncomplete')).kind, 'requestFailed');
    assert.equal(util.describeEdcbApiError(httpError(500, 'Internal Server Error')).kind, 'other');
});

test('管理者以外 (403) は権限の案内へ振り分ける', () => {
    const view = util.describeEdcbApiError(httpError(403, 'Forbidden'));
    assert.equal(view.kind, 'forbidden');
    assert.match(view.message, /システム管理者/);
});

test('応答が無い失敗は detail が null のままで其它になる', () => {
    const view = util.describeEdcbApiError(new Error('boom'));
    assert.equal(view.kind, 'other');
    assert.equal(view.detail, 'boom');
    assert.equal(util.describeEdcbApiError(null).detail, null);
});

test('未設定の案内は管理者だけ設定画面への導線を持つ', () => {
    const admin = util.describeEdcbSetupGuide(true);
    assert.equal(admin.linkText, 'サーバー設定を開く');
    assert.deepEqual(admin.linkTo, util.EDCB_SETTINGS_LINK_TO);
    assert.equal(admin.linkTo.path, '/settings/system');
    assert.equal(admin.linkTo.query.tab, 'config');
    assert.equal(admin.linkTo.query.keyword, 'edcb');
    assert.ok(admin.steps.length >= 2);

    const guest = util.describeEdcbSetupGuide(false);
    assert.equal(guest.linkText, null);
    assert.equal(guest.linkTo, null);
});

test('取り込み結果は成功件数と失敗理由へ集計する', () => {
    const summary = util.summarizeEdcbImportResults([
        { reserveId: 1, imported: true, addedReserveId: 10 },
        { reserveId: 2, imported: false, reason: '重複のためスキップ' },
        { reserveId: 3, imported: true, addedReserveId: 11 },
        { reserveId: 4, imported: false },
    ]);
    assert.equal(summary.total, 4);
    assert.equal(summary.succeeded, 2);
    assert.equal(summary.failed, 2);
    assert.deepEqual(summary.failures, [
        { reserveId: 2, reason: '重複のためスキップ' },
        { reserveId: 4, reason: '理由が返されませんでした' },
    ]);
});

test('取り込み結果が空なら 0 件', () => {
    const summary = util.summarizeEdcbImportResults([]);
    assert.equal(summary.total, 0);
    assert.equal(summary.succeeded, 0);
    assert.equal(summary.failed, 0);
    assert.deepEqual(summary.failures, []);
});

test('ドロップの同期結果は保存件数と未保存の理由へ集計する', () => {
    const summary = util.summarizeEdcbDropSyncResults([
        { recordedId: 5, synced: true, dropLogFileId: 7 },
        { recordedId: 6, synced: false, reason: 'dropLogFileId 済み' },
        { recordedId: 7, synced: false },
    ]);
    assert.equal(summary.total, 3);
    assert.equal(summary.succeeded, 1);
    assert.equal(summary.notSaved, 2);
    assert.deepEqual(summary.failures, [
        { recordedId: 6, reason: 'dropLogFileId 済み' },
        { recordedId: 7, reason: '理由が返されませんでした' },
    ]);
});

test('総ページ数は 0 件でも 1 ページ', () => {
    assert.equal(util.resolveEdcbTotalPages(0, 50), 1);
    assert.equal(util.resolveEdcbTotalPages(1, 50), 1);
    assert.equal(util.resolveEdcbTotalPages(50, 50), 1);
    assert.equal(util.resolveEdcbTotalPages(51, 50), 2);
    assert.equal(util.resolveEdcbTotalPages(3000, 50), 60);
});

test('ページ番号は件数が減ったあとも一覧内に収める', () => {
    assert.equal(util.resolveEdcbPage(1, 1), 1);
    assert.equal(util.resolveEdcbPage(9, 3), 3);
    assert.equal(util.resolveEdcbPage(0, 3), 1);
    assert.equal(util.resolveEdcbPage(-4, 3), 1);
    assert.equal(util.resolveEdcbPage(2.7, 3), 2);
    assert.equal(util.resolveEdcbPage(NaN, 3), 1);
});

test('ページ分割は渡された配列を書き換えず、範囲外ページも空でなく収める', () => {
    const items = Array.from({ length: 120 }, (_unused, index) => index);
    const first = util.paginateEdcbItems(items, 1, 50);
    assert.equal(first.length, 50);
    assert.equal(first[0], 0);
    assert.equal(first[49], 49);
    assert.equal(items.length, 120);

    const last = util.paginateEdcbItems(items, 3, 50);
    assert.equal(last.length, 20);
    assert.equal(last[0], 100);

    // 件数が減って範囲外になったページは最後のページへ寄せる
    assert.equal(util.paginateEdcbItems(items, 99, 50).length, 20);
    assert.equal(util.paginateEdcbItems([], 1, 50).length, 0);
    // ページサイズが不正でも落ちない
    assert.equal(util.paginateEdcbItems(items, 1, 0).length, 50);
});

test('日時表示は年・曜・時刻を分けて整える', () => {
    const millis = at(2026, 12, 9, 20, 30, 0);
    assert.equal(util.formatEdcbDate(millis), '2026/12/09');
    assert.equal(util.formatEdcbDayOfWeek(millis), '水');
    assert.equal(util.formatEdcbTime(millis), '20:30');
    assert.equal(util.formatEdcbStartAt(millis), '2026/12/09(水) 20:30');
});

test('件数は 3 桁区切りで整形する', () => {
    assert.equal(util.formatEdcbCount(0), '0');
    assert.equal(util.formatEdcbCount(999), '999');
    assert.equal(util.formatEdcbCount(1234), '1,234');
    assert.equal(util.formatEdcbCount(3000), '3,000');
});

test('1 ページの件数は数百〜数千件でも描画を軽くする 50 件', () => {
    assert.equal(util.EDCB_PAGE_SIZE, 50);
});

// ---------------------------------------------------------------------------
// 予約画面の EDCB 予約概要 (表示のみ)
// ---------------------------------------------------------------------------

const overviewItem = (reserveId, status, startAtMillis, channelId = 100001) => ({
    reserveId,
    title: `番組 ${reserveId}`,
    startAt: startAtMillis,
    endAt: startAtMillis + 3600000,
    channelId,
    status,
});

test('予約概要の表示判定は configured && showReserves のときだけ真', () => {
    assert.equal(util.shouldShowEdcbReserves({ configured: true, showReserves: true, allowImport: false }), true);
    assert.equal(util.shouldShowEdcbReserves({ configured: true, showReserves: true, allowImport: true }), true);
    assert.equal(util.shouldShowEdcbReserves({ configured: true, showReserves: false, allowImport: true }), false);
    assert.equal(util.shouldShowEdcbReserves({ configured: false, showReserves: true, allowImport: true }), false);
    assert.equal(util.shouldShowEdcbReserves({ configured: false, showReserves: false, allowImport: false }), false);
    // 取得に失敗して応答が無い場合も出さない (安全側)
    assert.equal(util.shouldShowEdcbReserves(null), false);
    assert.equal(util.shouldShowEdcbReserves(undefined), false);
});

test('予約概要の行は ended を除き開始日時の昇順に並ぶ', () => {
    const items = [
        overviewItem(4, 'ended', at(2026, 10, 1, 10, 0)),
        overviewItem(2, 'duplicate', at(2026, 10, 1, 14, 0)),
        overviewItem(1, 'importable', at(2026, 10, 1, 12, 0)),
        overviewItem(5, 'disabled', at(2026, 10, 1, 13, 0)),
        overviewItem(3, 'unknownChannel', at(2026, 10, 1, 11, 0), null),
        overviewItem(6, 'importable', at(2026, 10, 1, 16, 0)),
    ];
    const rows = util.buildEdcbOverviewRows(items, item => (item.channelId === null ? null : `局 ${item.channelId}`));

    // ended (reserveId 4) は出ず、開始日時の昇順 (同刻は元の順序のまま)
    assert.deepEqual(
        rows.map(row => row.item.reserveId),
        [3, 1, 5, 2, 6],
    );
    // 渡された配列は書き換えない
    assert.equal(items[0].reserveId, 4);
    assert.equal(items.length, 6);
});

test('予約概要の行は局名と日時を整形し、チップの種類を決める', () => {
    const items = [
        overviewItem(1, 'importable', at(2026, 10, 1, 12, 0)),
        overviewItem(2, 'duplicate', at(2026, 10, 1, 14, 0)),
        overviewItem(3, 'unknownChannel', at(2026, 10, 1, 11, 0), null),
        overviewItem(5, 'disabled', at(2026, 10, 1, 13, 0)),
    ];
    const rows = util.buildEdcbOverviewRows(items, item => (item.channelId === null ? null : `局 ${item.channelId}`));

    // importable と unknownChannel にはチップを出さない
    assert.equal(rows[0].item.reserveId, 3);
    assert.equal(rows[0].chip, null);
    assert.equal(rows[0].channelName, null); // channelId が null の行は局不明
    assert.equal(rows[1].item.reserveId, 1);
    assert.equal(rows[1].chip, null);
    assert.equal(rows[1].channelName, '局 100001');
    // duplicate は「EPGStation でも予約済み」、disabled は「EDCB 側で無効」
    assert.equal(rows[2].item.reserveId, 5);
    assert.deepEqual(rows[2].chip, { label: 'EDCB 側で無効', color: 'default' });
    assert.equal(rows[3].item.reserveId, 2);
    assert.deepEqual(rows[3].chip, { label: 'EPGStation でも予約済み', color: 'warning' });

    // 日時表示は既存の整形と同じ
    const row = rows[1];
    assert.equal(row.dateText, '2026/10/01');
    assert.equal(row.dowText, '木');
    assert.equal(row.timeText, '12:00');
    assert.equal(row.startAtText, '2026/10/01(木) 12:00');
});

test('予約概要の行は局名を渡さなくても組み立てられる', () => {
    const rows = util.buildEdcbOverviewRows([overviewItem(1, 'importable', at(2026, 10, 1, 12, 0))]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].channelName, null);
    assert.equal(rows[0].chip, null);
});

test('予約概要の先頭で切る件数は 20 件', () => {
    assert.equal(util.EDCB_OVERVIEW_LIMIT, 20);
});
