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

// ---------------------------------------------------------------------------
// 予約画面の EDCB 予約の制御 (操作あり。edcb.allowControl)
// ---------------------------------------------------------------------------

/** 制御用の予約 1 件を作る (既定は有効・優先度 2・追従・マージン既定) */
const controlItem = (reserveId, overrides = {}) => ({
    reserveId,
    title: `番組 ${reserveId}`,
    startAt: at(2026, 10, 1, 12, 0),
    endAt: at(2026, 10, 1, 13, 0),
    stationName: '試験用テレビ',
    channelId: 100001,
    programId: 1000 + reserveId,
    enabled: true,
    priority: 2,
    tuijyuu: true,
    pittari: false,
    startMarginSec: null,
    endMarginSec: null,
    comment: '',
    overlapMode: 0,
    ...overrides,
});

test('予約制御の表示判定は allowControl のときだけ真 (showReserves とは無関係)', () => {
    assert.equal(util.shouldShowEdcbControl({ configured: true, showReserves: false, allowImport: false, allowControl: true }), true);
    assert.equal(util.shouldShowEdcbControl({ configured: true, showReserves: true, allowImport: true, allowControl: true }), true);
    assert.equal(util.shouldShowEdcbControl({ configured: true, showReserves: true, allowImport: true, allowControl: false }), false);
    assert.equal(util.shouldShowEdcbControl({ configured: false, showReserves: true, allowImport: true, allowControl: false }), false);
    // 取得に失敗して応答が無い場合も出さない (安全側)
    assert.equal(util.shouldShowEdcbControl(null), false);
    assert.equal(util.shouldShowEdcbControl(undefined), false);
});

test('制御用の予約は終了時刻で終了を判定する (開始時刻ではない)', () => {
    const now = at(2026, 10, 1, 12, 30);
    // 進行中 (開始済み・終了予定) は終了でない
    assert.equal(util.isEdcbControlReserveEnded(controlItem(1, { startAt: at(2026, 10, 1, 12, 0), endAt: at(2026, 10, 1, 13, 0) }), now), false);
    // 終了済みの行
    assert.equal(util.isEdcbControlReserveEnded(controlItem(1, { startAt: at(2026, 10, 1, 11, 0), endAt: at(2026, 10, 1, 12, 0) }), now), true);
    // endAt がちょうど今も終了扱い
    assert.equal(util.isEdcbControlReserveEnded(controlItem(1, { endAt: now }), now), true);
});

test('制御用のチップは無効と重複録画モードから決める', () => {
    assert.deepEqual(util.describeEdcbControlChips(controlItem(1, { enabled: true, overlapMode: 0 })), []);
    assert.deepEqual(util.describeEdcbControlChips(controlItem(1, { enabled: false })), [{ label: '無効', color: 'default' }]);
    assert.deepEqual(util.describeEdcbControlChips(controlItem(1, { overlapMode: 1 })), [{ label: '一部録画', color: 'warning' }]);
    assert.deepEqual(util.describeEdcbControlChips(controlItem(1, { overlapMode: 2 })), [{ label: 'チューナー不足', color: 'error' }]);
    // 無効と重複録画は同時に立つ
    assert.deepEqual(util.describeEdcbControlChips(controlItem(1, { enabled: false, overlapMode: 2 })), [
        { label: '無効', color: 'default' },
        { label: 'チューナー不足', color: 'error' },
    ]);
});

test('制御用の行は終了を除き開始日時の昇順に並べ、無効とチップを決める', () => {
    const now = at(2026, 10, 1, 12, 0);
    const items = [
        controlItem(2, { startAt: at(2026, 10, 1, 14, 0), endAt: at(2026, 10, 1, 15, 0) }),
        controlItem(1, { startAt: at(2026, 10, 1, 12, 0), endAt: at(2026, 10, 1, 13, 0) }),
        controlItem(3, { startAt: at(2026, 10, 1, 10, 0), endAt: at(2026, 10, 1, 11, 0) }), // 終了済み
        controlItem(4, { startAt: at(2026, 10, 1, 13, 0), endAt: at(2026, 10, 1, 14, 0), enabled: false, overlapMode: 1 }),
    ];
    const rows = util.buildEdcbControlOverviewRows(items, now);

    // 終了 (3) を除き開始日時の昇順 (1 → 4 → 2)
    assert.deepEqual(
        rows.map(row => row.item.reserveId),
        [1, 4, 2],
    );
    // 無効の行は薄く表示する判定と「無効」「一部録画」のチップ
    assert.equal(rows[1].disabled, true);
    assert.deepEqual(rows[1].chips, [
        { label: '無効', color: 'default' },
        { label: '一部録画', color: 'warning' },
    ]);
    // 有効な行はチップなし
    assert.deepEqual(rows[0].chips, []);
    // 日時表示は既存の整形と同じ
    assert.equal(rows[0].startAtText, '2026/10/01(木) 12:00');
    // 渡された配列は書き換えない
    assert.equal(items.length, 4);
});

test('制御用の予約は番組 ID で引ける (無ければ null)', () => {
    const items = [controlItem(1, { programId: 500 }), controlItem(2, { programId: 600 })];
    assert.equal(util.findEdcbControlReserve(items, 600).reserveId, 2);
    assert.equal(util.findEdcbControlReserve(items, 700), null);
    assert.equal(util.findEdcbControlReserve(items, null), null);
    assert.equal(util.findEdcbControlReserve([], 500), null);
});

test('設定の差分は変更した項目だけを含み、マージンは両方またはなしで送る', () => {
    const original = controlItem(1, { priority: 2, tuijyuu: true, pittari: false, startMarginSec: null, endMarginSec: null });
    const base = { priority: 2, tuijyuu: true, pittari: false, useDefaultMargin: true, startMarginSec: 0, endMarginSec: 0 };

    // 何も変えていなければ空
    assert.deepEqual(util.buildEdcbControlChgOption(original, base), {});
    // 優先度だけ
    assert.deepEqual(util.buildEdcbControlChgOption(original, { ...base, priority: 5 }), { priority: 5 });
    // 追従とぴったり
    assert.deepEqual(util.buildEdcbControlChgOption(original, { ...base, tuijyuu: false, pittari: true }), { tuijyuu: false, pittari: true });
    // マージン: 既定 (null) から秒へ。開始・終了の両方送る
    assert.deepEqual(util.buildEdcbControlChgOption(original, { ...base, useDefaultMargin: false, startMarginSec: 60, endMarginSec: -30 }), {
        startMarginSec: 60,
        endMarginSec: -30,
    });
    // マージン: 秒から既定へ (元が秒なら既定へ戻す)
    const withMargin = controlItem(1, { startMarginSec: 60, endMarginSec: 60 });
    assert.deepEqual(util.buildEdcbControlChgOption(withMargin, { ...base, useDefaultMargin: true }), { useDefaultMargin: true });
    // マージン: 秒が元と同じなら送らない
    assert.deepEqual(util.buildEdcbControlChgOption(withMargin, { ...base, useDefaultMargin: false, startMarginSec: 60, endMarginSec: 60 }), {});
    // 既定 (null) の予約で「EDCB の既定を使う」を外して 0/0 のまま保存すると、明示的な 0 秒になる
    assert.deepEqual(util.buildEdcbControlChgOption(original, { ...base, useDefaultMargin: false, startMarginSec: 0, endMarginSec: 0 }), {
        startMarginSec: 0,
        endMarginSec: 0,
    });
});

test('制御のエラーは 409/404/502/403/400 を分かる日本語の種別にする', () => {
    const conflict = util.describeEdcbControlError(httpError(409, 'EdcbControlConflict: reserve 1'));
    assert.equal(conflict.kind, 'conflict');
    assert.match(conflict.message, /すでに EDCB で予約/);

    const notFound = util.describeEdcbControlError(httpError(404, 'EdcbControlNotFound: reserve 1'));
    assert.equal(notFound.kind, 'notFound');
    assert.match(notFound.message, /見つかりません/);

    assert.equal(util.describeEdcbControlError(httpError(502, 'EdcbRequestFailed: socket hang up')).kind, 'requestFailed');
    assert.equal(util.describeEdcbControlError(new Error('EdcbRequestFailed')).kind, 'requestFailed');

    const forbidden = util.describeEdcbControlError(httpError(403, 'EdcbControlNotAllowed'));
    assert.equal(forbidden.kind, 'forbidden');
    assert.match(forbidden.message, /許可されていません/);

    assert.equal(util.describeEdcbControlError(httpError(400, 'EdcbControlBadRequest: priority')).kind, 'badRequest');
    assert.equal(util.describeEdcbControlError(httpError(503, 'EdcbIsNotConfigured')).kind, 'unconfigured');
    assert.equal(util.describeEdcbControlError(httpError(500, 'Internal Server Error')).kind, 'other');
});

// EDCB の動作状況 (録画中などの状態・通知・チューナー)
const activityEvent = (count, level, minor, message = 'm') => ({ count, kind: 'k', time: 0, message, level, minor });

test('動作状態の表示: 待機中 / 録画中 / EPG 取得中 / 不明', () => {
    assert.equal(util.describeEdcbServerStatus('normal').label, '待機中');
    assert.equal(util.describeEdcbServerStatus('recording').label, '録画中');
    assert.equal(util.describeEdcbServerStatus('recording').color, 'error');
    assert.equal(util.describeEdcbServerStatus('epgcap').label, 'EPG 取得中');
    assert.equal(util.describeEdcbServerStatus('unknown').label, '状態不明');
});

test('通知の色は error / warning / 通常', () => {
    assert.equal(util.describeEdcbEventColor('error'), 'error');
    assert.equal(util.describeEdcbEventColor('warn'), 'warning');
    assert.equal(util.describeEdcbEventColor('info'), 'grey');
});

test('通知の選択: minor は showMinor のときだけ、新しい順のまま件数を制限する', () => {
    const events = [activityEvent(5, 'error', false), activityEvent(4, 'info', true), activityEvent(3, 'info', false), activityEvent(2, 'warn', false)];
    assert.deepEqual(
        util.selectEdcbActivityEvents(events, false, 10).map(e => e.count),
        [5, 3, 2],
    );
    assert.deepEqual(
        util.selectEdcbActivityEvents(events, true, 10).map(e => e.count),
        [5, 4, 3, 2],
    );
    assert.deepEqual(
        util.selectEdcbActivityEvents(events, true, 2).map(e => e.count),
        [5, 4],
    );
});

test('新しい失敗の検出: 初回は知らせず、あとから増えた error だけを返す', () => {
    const events = [activityEvent(9, 'error', false), activityEvent(8, 'info', false), activityEvent(7, 'error', false)];
    assert.deepEqual(util.findNewEdcbErrorEvents(events, null), []);
    assert.deepEqual(
        util.findNewEdcbErrorEvents(events, 7).map(e => e.count),
        [9],
    );
    assert.deepEqual(util.findNewEdcbErrorEvents(events, 9), []);
    assert.equal(util.maxEdcbEventCount(events), 9);
    assert.equal(util.maxEdcbEventCount([]), 0);
});

test('チューナーの表示: 名前・状態・録画中の番組・ドロップ/スクランブル/信号', () => {
    const base = { tunerId: 0x10001, tunerName: 'BonDriver_NetworkProxy_00_Fukushima.dll', recording: true, epgCap: false, drop: 1234, scramble: 0, signalLevel: 23.456, reserveId: 1, title: 'ニュース', stationName: 'NHK', startAt: 1, endAt: 2 };
    const view = util.describeEdcbTuner(base);
    assert.equal(view.name, 'BonDriver_NetworkProxy_00_Fukushima');
    assert.equal(view.stateLabel, '録画中');
    assert.equal(view.stateColor, 'error');
    assert.equal(view.programText, 'ニュース (NHK)');
    assert.equal(view.qualityText, 'ドロップ 1,234 / スクランブル 0 / 信号 23.5');
    assert.equal(view.hasQualityIssue, true);

    const epg = util.describeEdcbTuner({ ...base, tunerName: null, recording: false, epgCap: true, drop: 0, title: null, stationName: null });
    assert.equal(epg.name, 'チューナー 10001');
    assert.equal(epg.stateLabel, 'EPG 取得中');
    assert.equal(epg.programText, null);
    assert.equal(epg.hasQualityIssue, false);
    assert.equal(util.describeEdcbTuner({ ...base, recording: false, epgCap: false, title: 'x', stationName: '' }).stateLabel, '待機');
    assert.equal(util.describeEdcbTuner({ ...base, stationName: '' }).programText, 'ニュース');
});

test('動作状況の欄は制御が許可されているときだけ出す', () => {
    assert.equal(util.shouldShowEdcbActivity({ configured: true, showReserves: false, allowImport: false, allowControl: true }), true);
    assert.equal(util.shouldShowEdcbActivity({ configured: true, showReserves: true, allowImport: true, allowControl: false }), false);
    assert.equal(util.shouldShowEdcbActivity(null), false);
});

// EDCB の録画結果・自動予約
test('録画結果の色: 正常は success、注意は warning、失敗は error', () => {
    assert.equal(util.describeEdcbRecResultColor('info'), 'success');
    assert.equal(util.describeEdcbRecResultColor('warn'), 'warning');
    assert.equal(util.describeEdcbRecResultColor('error'), 'error');
});

test('録画の長さ: 分・時間・時間分', () => {
    assert.equal(util.formatEdcbDuration(30 * 60000), '30分');
    assert.equal(util.formatEdcbDuration(60 * 60000), '1時間');
    assert.equal(util.formatEdcbDuration(90 * 60000), '1時間30分');
    assert.equal(util.formatEdcbDuration(0), '0分');
    assert.equal(util.formatEdcbDuration(-5), '0分');
});

test('録画結果の品質: どちらも 0 なら「ドロップなし」、あれば件数 (桁区切り)', () => {
    assert.equal(util.describeEdcbRecResultQuality({ drops: 0, scrambles: 0 }), 'ドロップなし');
    assert.equal(util.describeEdcbRecResultQuality({ drops: 1234, scrambles: 0 }), 'ドロップ 1,234 / スクランブル 0');
    assert.equal(util.describeEdcbRecResultQuality({ drops: 0, scrambles: 2 }), 'ドロップ 0 / スクランブル 2');
});

test('録画結果のページ数: 20 件で 1 ページ、0 件でも 1', () => {
    assert.equal(util.resolveEdcbResultPages(0), 1);
    assert.equal(util.resolveEdcbResultPages(20), 1);
    assert.equal(util.resolveEdcbResultPages(21), 2);
    assert.deepEqual(util.EDCB_RESULT_FILTERS.map(f => f.value), ['all', 'problem', 'error']);
});

test('曜日と時刻: 月・金、毎日、指定なし、24 時を超える時刻', () => {
    assert.equal(util.formatEdcbDaysOfWeek([1, 5]), '月・金');
    assert.equal(util.formatEdcbDaysOfWeek([0, 1, 2, 3, 4, 5, 6]), '毎日');
    assert.equal(util.formatEdcbDaysOfWeek([]), '指定なし');
    assert.equal(util.formatEdcbSecOfDay(7 * 3600 + 5 * 60), '07:05');
    assert.equal(util.formatEdcbSecOfDay(25 * 3600 + 30 * 60), '25:30');
});

test('自動予約の表示: キーワード・検索方法・条件・無効の印', () => {
    const base = { id: 1, keyword: 'ニュース', notKeyword: '', note: '', disabled: false, regExp: true, titleOnly: true, caseSensitive: false, aimai: false, serviceCount: 2, contentCount: 0, dateCount: 7, addCount: 5, priority: 2, recEnabled: true };
    const view = util.describeEdcbAutoAdd(base);
    assert.equal(view.title, 'ニュース');
    assert.deepEqual(view.methods, ['正規表現', '番組名のみ']);
    assert.deepEqual(view.conditions, ['2 局', '日時 7 件']);
    assert.deepEqual(view.flags, []);
    const off = util.describeEdcbAutoAdd({ ...base, keyword: '', disabled: true, recEnabled: false, regExp: false, titleOnly: false, serviceCount: 0, dateCount: 0, aimai: true, caseSensitive: true });
    assert.equal(off.title, '(キーワードなし)');
    assert.deepEqual(off.flags, ['無効', '録画しない']);
    assert.deepEqual(off.methods, ['大文字小文字を区別', 'あいまい検索']);
    assert.deepEqual(off.conditions, []);
});

test('曜日指定の自動予約の一行表示', () => {
    assert.equal(util.describeEdcbManualAdd({ id: 1, title: 't', stationName: '局', daysOfWeek: [1, 5], startSec: 7 * 3600, durationSec: 1800, priority: 2, recEnabled: true }), '月・金 07:00 (30分) 局');
    assert.equal(util.describeEdcbManualAdd({ id: 1, title: 't', stationName: '', daysOfWeek: [], startSec: 0, durationSec: 3600, priority: 2, recEnabled: true }), '指定なし 00:00 (1時間)');
});

test('録画結果・自動予約の欄は制御が許可されているときだけ出す', () => {
    assert.equal(util.shouldShowEdcbInfoPanels({ configured: true, showReserves: false, allowImport: false, allowControl: true }), true);
    assert.equal(util.shouldShowEdcbInfoPanels({ configured: true, showReserves: false, allowImport: false, allowControl: false }), false);
    assert.equal(util.shouldShowEdcbInfoPanels(undefined), false);
});

test('直近 24 時間の要約: 取得できなければ出さず、問題なし / 注意のみ / 失敗ありを分ける', () => {
    assert.equal(util.describeEdcbRecentSummary(null), null);
    assert.equal(util.describeEdcbRecentSummary(undefined), null);
    assert.deepEqual(util.describeEdcbRecentSummary({ errorCount: 0, warnCount: 0, items: [] }), { text: '直近 24 時間の録画に問題はありません', color: 'success', hasProblem: false });
    assert.deepEqual(util.describeEdcbRecentSummary({ errorCount: 0, warnCount: 3, items: [] }), { text: '直近 24 時間: 注意 3', color: 'warning', hasProblem: true });
    assert.deepEqual(util.describeEdcbRecentSummary({ errorCount: 1, warnCount: 1200, items: [] }), { text: '直近 24 時間: 失敗 1 / 注意 1,200', color: 'error', hasProblem: true });
});

// 引き継ぎ・コピーの結果の説明
test('引き継ぎの結果: 完了 / 元のまま / 巻き戻し / 二重録画の恐れ を、向きに合わせた文にする', () => {
    const ok = util.describeEdcbTakeoverResult({ takenOver: true, createdReserveId: 9, failure: null }, 'toEpgstation');
    assert.equal(ok.severity, 'success');
    assert.match(ok.message, /EPGStation へ引き継ぎました.*EDCB 側の予約は無効に/);
    assert.match(util.describeEdcbTakeoverResult({ takenOver: true, createdReserveId: 9, failure: null }, 'toEdcb').message, /EDCB へ引き継ぎました.*EPGStation 側の予約は取り消し/);

    const failed = util.describeEdcbTakeoverResult({ takenOver: false, createdReserveId: null, failure: 'ImportFailed', reason: 'duplicate' }, 'toEpgstation');
    assert.equal(failed.severity, 'warning');
    assert.match(failed.message, /EDCB 側の予約はそのままです \(duplicate\)/);

    const rolled = util.describeEdcbTakeoverResult({ takenOver: false, createdReserveId: null, failure: 'RolledBack' }, 'toEdcb');
    assert.equal(rolled.severity, 'warning');
    assert.match(rolled.message, /元に戻しました/);

    const risk = util.describeEdcbTakeoverResult({ takenOver: false, createdReserveId: 5, failure: 'DuplicateRisk', reason: 'x' }, 'toEpgstation');
    assert.equal(risk.severity, 'error');
    assert.match(risk.message, /二重録画.*手動で削除/);
});

test('コピーの結果: 無効にした/しない の違い・巻き戻し・二重録画の恐れを説明する', () => {
    const withDisable = util.describeEdcbRuleCopyResult({ copied: true, createdId: 1, failure: null }, 'ruleToEdcb', true);
    assert.equal(withDisable.severity, 'success');
    assert.match(withDisable.message, /EDCB の自動予約 としてコピーし、EPGStation のルール は無効に/);
    const noDisable = util.describeEdcbRuleCopyResult({ copied: true, createdId: 1, failure: null }, 'edcbToRule', false);
    assert.match(noDisable.message, /EPGStation のルール としてコピーしました.*二重録画/);

    assert.match(util.describeEdcbRuleCopyResult({ copied: false, createdId: null, failure: 'CopyFailed', reason: 'down' }, 'ruleToEdcb', true).message, /コピーできませんでした。EPGStation のルール はそのままです \(down\)/);
    assert.equal(util.describeEdcbRuleCopyResult({ copied: false, createdId: null, failure: 'RolledBack' }, 'edcbToRule', true).severity, 'warning');
    const risk = util.describeEdcbRuleCopyResult({ copied: false, createdId: 3, failure: 'DuplicateRisk' }, 'edcbToRule', true);
    assert.equal(risk.severity, 'error');
    assert.match(risk.message, /二重録画/);
});

test('コピーの下見の要約: キーワード・除外 (長いものは省略)・局・ジャンル・時間帯・優先度・状態', () => {
    const lines = util.describeEdcbRuleCopyPreview({ ok: true, unsupported: [], keyword: 'ニュース', notKeyword: 'あ'.repeat(80), serviceCount: 0, genreCount: 2, timeCount: 0, priority: 3, enabled: false });
    assert.equal(lines[0], 'キーワード: ニュース');
    assert.match(lines[1], /^除外キーワード: あ{60}…$/);
    assert.ok(lines.includes('局: 全局'));
    assert.ok(lines.includes('ジャンル: 2 件'));
    assert.equal(lines.some(l => l.startsWith('時間帯')), false);
    assert.ok(lines.includes('状態: 無効'));
    assert.deepEqual(util.describeEdcbRuleCopyPreview({ ok: true, unsupported: [], keyword: '', notKeyword: '', serviceCount: 2, genreCount: 0, timeCount: 1, priority: 2, enabled: true }).slice(0, 3), ['キーワード: (なし)', '局: 2 局', '時間帯: 1 件']);
});

// EDCB と EPGStation の番組表の差
const diffService = (channelId, onlyEdcbCount, onlyEpgstationCount) => ({ channelId, name: `局${channelId}`, edcbCount: 10, epgstationCount: 10, onlyEdcb: [], onlyEpgstation: [], onlyEdcbCount, onlyEpgstationCount });

test('番組表の差の要約: 差がなければ success、あれば差のある局数と番組数。比べていない局も知らせる', () => {
    const none = util.summarizeEdcbEpgDiff({ checkedAt: 0, hours: 3, checkedChannels: 12, skippedChannels: 0, services: [diffService(1, 0, 0), diffService(2, 0, 0)] });
    assert.deepEqual(none, { text: '12 局を比べ、今後 3 時間の番組表に差はありません', color: 'success', mismatchChannels: 0, mismatchEvents: 0 });

    const some = util.summarizeEdcbEpgDiff({ checkedAt: 0, hours: 6, checkedChannels: 3, skippedChannels: 2, services: [diffService(1, 2, 0), diffService(2, 0, 0), diffService(3, 1, 4)] });
    assert.equal(some.color, 'warning');
    assert.equal(some.mismatchChannels, 2);
    assert.equal(some.mismatchEvents, 7);
    assert.match(some.text, /3 局のうち 2 局に差があります \(片方にしかない番組 7 件\)/);
    assert.match(some.text, /2 局は比べていません/);
});

test('番組表の差: 差のある局だけを差の多い順 (同数は局 ID 順) に並べる', () => {
    const diff = { checkedAt: 0, hours: 3, checkedChannels: 4, skippedChannels: 0, services: [diffService(5, 1, 0), diffService(2, 0, 0), diffService(3, 3, 2), diffService(1, 1, 0)] };
    assert.deepEqual(util.pickEdcbEpgDiffMismatches(diff).map(s => s.channelId), [3, 1, 5]);
    assert.deepEqual([...util.EDCB_EPG_DIFF_HOURS], [3, 6, 12]);
});

// ルール一覧に出す EDCB の自動予約 (編集フォームと反映)
const autoAddItem = (overrides = {}) => ({
    id: 1, keyword: 'ニュース', notKeyword: '再', note: '', disabled: false, regExp: false, titleOnly: true, caseSensitive: false, aimai: false, serviceCount: 2, contentCount: 1, dateCount: 1,
    addCount: 5, priority: 2, recEnabled: true, channelIds: [10, 20], unmappedServiceCount: 0, genres: [{ genre: 6, subGenre: 2 }], notContent: false, times: [], timesComplex: false,
    notDate: false, durationMinSec: 0, durationMaxSec: 0, ...overrides,
});

test('編集フォーム: いまの値から始まり、変更した項目だけを更新内容にする。変更がなければ null', () => {
    const item = autoAddItem();
    const form = util.buildEdcbAutoAddForm(item);
    assert.deepEqual(form, { enabled: true, priority: 2, keyword: 'ニュース', notKeyword: '再', note: '', regExp: false, titleOnly: true, caseSensitive: false, aimai: false, channelIds: [10, 20], genres: [{ genre: 6, subGenre: 2 }] });
    assert.equal(util.buildEdcbAutoAddChgOption(item, form), null);

    assert.deepEqual(util.buildEdcbAutoAddChgOption(item, { ...form, keyword: '新番組', priority: 4, enabled: false, regExp: true }), { enabled: false, priority: 4, keyword: '新番組', regExp: true });
    // 局・ジャンルは並びが違うだけなら変更なし、内容が変われば配列を送る
    assert.equal(util.buildEdcbAutoAddChgOption(item, { ...form, channelIds: [20, 10] }), null);
    assert.deepEqual(util.buildEdcbAutoAddChgOption(item, { ...form, channelIds: [10] }), { channelIds: [10] });
    assert.deepEqual(util.buildEdcbAutoAddChgOption(item, { ...form, genres: [] }), { genres: [] });
    assert.deepEqual(util.buildEdcbAutoAddChgOption(item, { ...form, genres: [{ genre: 6 }] }), { genres: [{ genre: 6 }] });
    // フォームを書き換えても元の自動予約は変わらない
    form.channelIds.push(99);
    assert.deepEqual(item.channelIds, [10, 20]);
});

test('編集フォームの検証: 条件がすべて空は不可、長すぎるキーワードは不可', () => {
    const base = util.buildEdcbAutoAddForm(autoAddItem());
    assert.deepEqual(util.validateEdcbAutoAddForm(base), []);
    assert.equal(util.validateEdcbAutoAddForm({ ...base, keyword: ' ', genres: [], channelIds: [] }).length, 1);
    assert.deepEqual(util.validateEdcbAutoAddForm({ ...base, keyword: '', genres: [], channelIds: [3] }), []);
    assert.equal(util.validateEdcbAutoAddForm({ ...base, keyword: 'x'.repeat(1001) }).length, 1);
    assert.equal(util.validateEdcbAutoAddForm({ ...base, notKeyword: 'x'.repeat(4001) }).length, 1);
});

test('時間帯の説明: 曜日をまとめ、日をまたぐ窓の終了時刻と、毎日・分単位を読める文にする', () => {
    assert.deepEqual(util.describeEdcbAutoAddTimes([{ start: 18, range: 12, week: 0b0000110 }]), ['月・火 18:00〜06:00']);
    assert.deepEqual(util.describeEdcbAutoAddTimes([{ start: 7, startMinute: 30, rangeMinute: 45, week: 0b1111111 }]), ['毎日 07:30〜08:15']);
    assert.deepEqual(util.describeEdcbAutoAddTimes([]), []);
});

// 自動予約の条件で選ばれる番組
test('選ばれる番組: 日時・局名の一行表示と、件数の要約 (なし / 全件 / 先頭のみ)', () => {
    const item = { eventId: 1, title: '番組', startAt: at(2026, 12, 12, 23, 0), endAt: at(2026, 12, 12, 23, 30), stationName: '試験局', channelId: 1 };
    assert.equal(util.formatEdcbMatchTime(item), '12/12(土) 23:00 〜 23:30 試験局');
    assert.equal(util.formatEdcbMatchTime({ ...item, stationName: '' }), '12/12(土) 23:00 〜 23:30');
    assert.equal(util.describeEdcbMatchesSummary({ total: 0, items: [] }), 'これから放送される該当番組はありません');
    assert.equal(util.describeEdcbMatchesSummary({ total: 2, items: [item, item] }), '該当 2 件');
    assert.equal(util.describeEdcbMatchesSummary({ total: 1200, items: Array(50).fill(item) }), '先頭 50 件を表示 (該当 1,200 件)');
});

test('字幕設定の差分とrevisionを送信し、旧サーバーには送らない',()=>{
    const original={priority:2,tuijyuu:true,pittari:false,startMarginSec:null,endMarginSec:null,serviceDataMode:'default',revision:'a'.repeat(64)};
    const draft={priority:2,tuijyuu:true,pittari:false,useDefaultMargin:true,startMarginSec:0,endMarginSec:0,serviceDataMode:'both'};
    assert.deepEqual(util.buildEdcbControlChgOption(original,draft),{serviceDataMode:'both',expectedRevision:original.revision});
    assert.deepEqual(util.buildEdcbControlChgOption({...original,revision:undefined},draft),{});
    assert.deepEqual(util.buildEdcbControlChgOption(original,{...draft,serviceDataMode:'default'}),{});
});
