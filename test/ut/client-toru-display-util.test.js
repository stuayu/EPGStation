'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');

const HIGH = { count: 500, popularityLevel: 'so-many' };
const NORMAL = { count: 0, popularityLevel: 'normal' };

test('トル数 0 は未取得ではなく有効な値として扱う', async () => {
    const u = await import('../../client/src/util/ToruDisplayUtil.mjs');
    assert.equal(u.isToruAvailable({ count: 0, popularityLevel: 'normal' }), true);
    assert.equal(u.isToruAvailable(null), false);
    assert.equal(u.isToruAvailable(undefined), false);
    assert.equal(u.isToruAvailable({ count: Number.NaN }), false);
    assert.equal(u.formatToruCount(0), '0');
});

test('番組詳細に全国計・集計局数・この局の値を表示し、旧応答では従来表示へ戻す', async () => {
    const u = await import('../../client/src/util/ToruDisplayUtil.mjs');
    assert.equal(u.formatToruNationalSummary(12345, 47, 321), '全国 12,345 トル (47局計)・この局 321');
    assert.equal(u.formatToruNationalSummary(0, 1, 0), '全国 0 トル (1局計)・この局 0');
    assert.equal(u.formatToruNationalSummary(100, undefined, 25), null);
    assert.equal(u.formatToruNationalSummary(100, 4, null), null);
});

test('全国と地域の表示値を切り替え、地域統計がない旧応答は全国値へ戻す', async () => {
    const u = await import('../../client/src/util/ToruDisplayUtil.mjs');
    const item = {
        count: 1200,
        stationCount: 4,
        localCount: 180,
        highlightBase: 300,
        ratio: 4,
        popularityLevel: 'many',
        localHighlightBase: 60,
        localRatio: 3,
        localPopularityLevel: 'normal',
    };
    assert.deepEqual(u.resolveToruDisplayValues(item, 'national'), {
        count: 1200,
        highlightBase: 300,
        ratio: 4,
        popularityLevel: 'many',
    });
    assert.deepEqual(u.resolveToruDisplayValues(item, 'local'), {
        count: 180,
        highlightBase: 60,
        ratio: 3,
        popularityLevel: 'normal',
    });
    assert.deepEqual(u.resolveToruDisplayValues({ ...item, localCount: undefined, localRatio: undefined }, 'local'), {
        count: 1200,
        highlightBase: 60,
        ratio: 4,
        popularityLevel: 'normal',
    });
});

test('番組詳細は選択中の範囲を先に出して全国値も併記する', async () => {
    const u = await import('../../client/src/util/ToruDisplayUtil.mjs');
    assert.equal(u.formatToruCountSummary(12345, 47, 321, 'national'), '全国 12,345 トル (47局計)・この局 321');
    assert.equal(u.formatToruCountSummary(12345, 47, 321, 'local'), 'この地域 321 トル・全国 12,345 トル');
    assert.equal(u.formatToruCountSummary(12345, 47, null, 'local'), null);
});

test('人気度の段階はラベル・色クラス・アイコンを持つ (色だけに頼らない)', async () => {
    const u = await import('../../client/src/util/ToruDisplayUtil.mjs');
    assert.equal(u.getToruLevelLabel('festival'), 'お祭り');
    assert.equal(u.getToruLevelLabel(null), '');
    assert.equal(u.getToruLevelClass('many'), 'toru-level-many');
    assert.equal(u.getToruLevelClass(null), 'toru-level-none');
    assert.equal(u.getToruLevelIcon('festival'), 'mdi-party-popper');
    assert.equal(u.formatToruRatio(3.456), '3.5倍');
    assert.equal(u.formatToruRatio(null), null);
    assert.equal(u.getToruGroupLabel(5), '110度CS');
});

test('番組表の表示モードごとに強調と表示を決める', async () => {
    const u = await import('../../client/src/util/ToruDisplayUtil.mjs');
    assert.deepEqual(u.resolveGuideToruMode('standard', NORMAL, false), {
        visible: true,
        emphasized: false,
        showCount: true,
    });
    assert.deepEqual(u.resolveGuideToruMode('standard', HIGH, false), {
        visible: true,
        emphasized: true,
        showCount: true,
    });
    // 人気番組のみ: 通常の番組は出さない
    assert.equal(u.resolveGuideToruMode('popular', NORMAL, false).visible, false);
    assert.equal(u.resolveGuideToruMode('popular', HIGH, true).visible, true);
    // 人気かつ未予約: 予約済みは強調しない
    assert.equal(u.resolveGuideToruMode('popular-unreserved', HIGH, true).visible, false);
    assert.equal(u.resolveGuideToruMode('popular-unreserved', HIGH, false).emphasized, true);
    // 数値のみは強調無し、非表示は何も出さない
    assert.deepEqual(u.resolveGuideToruMode('number', HIGH, false), {
        visible: true,
        emphasized: false,
        showCount: true,
    });
    assert.equal(u.resolveGuideToruMode('hidden', HIGH, false).visible, false);
    // 未取得は表示モードに関係なく出さない
    assert.equal(u.resolveGuideToruMode('standard', null, false).visible, false);
});

test('短時間番組はトル数を省く', async () => {
    const u = await import('../../client/src/util/ToruDisplayUtil.mjs');
    assert.equal(u.shouldOmitToruForCell(14), true);
    assert.equal(u.shouldOmitToruForCell(15), false);
    assert.equal(u.shouldOmitToruForCell(Number.NaN), true);
});

test('番組表の予約 class は ReservationStatus に変換する (ルール有無で手動と区別)', async () => {
    const u = await import('../../client/src/util/ToruDisplayUtil.mjs');
    assert.equal(u.summaryFromReserveType('reserve', undefined), 'manual');
    assert.equal(u.summaryFromReserveType('reserve', null), 'manual');
    assert.equal(u.summaryFromReserveType('reserve', 3), 'rule');
    assert.equal(u.summaryFromReserveType('conflict'), 'conflict');
    assert.equal(u.summaryFromReserveType('skip'), 'skipped');
    assert.equal(u.summaryFromReserveType('overlap'), 'duplicate');
    assert.equal(u.summaryFromReserveType(undefined), 'unreserved');
});

test('競合・スキップ・重複は正常予約として扱わない', async () => {
    const u = await import('../../client/src/util/ToruDisplayUtil.mjs');
    for (const status of ['conflict', 'skipped', 'duplicate']) {
        const view = u.toReservationView({ status, reserveIds: [1] });
        assert.equal(view.isReserved, false, status);
        assert.equal(view.tone, 'warning', status);
    }
    assert.equal(u.toReservationView({ status: 'manual', reserveIds: [1] }).isReserved, true);
    assert.equal(u.toReservationView({ status: 'recorded', recordedIds: [9] }).isReserved, true);
    assert.equal(u.toReservationView({ status: 'recording', reserveIds: [2] }).tone, 'reserved');
});

test('部分録画・録画失敗を正常な録画済みとして表示しない', async () => {
    const u = await import('../../client/src/util/ToruDisplayUtil.mjs');
    assert.equal(u.toReservationView({ status: 'partial', recordedIds: [1] }).label, '部分録画');
    assert.equal(u.toReservationView({ status: 'partial', recordedIds: [1] }).isReserved, false);
    assert.equal(u.toReservationView({ status: 'failed', recordedIds: [2] }).label, '録画失敗');
    assert.equal(u.toReservationView({ status: 'failed', recordedIds: [2] }).isReserved, false);
});

test('状態未確認 (null / unknown) は未予約として描かない', async () => {
    const u = await import('../../client/src/util/ToruDisplayUtil.mjs');
    for (const summary of [null, undefined, 'unknown', { status: 'not-a-status' }]) {
        const view = u.toReservationView(summary);
        assert.equal(view.status, 'unknown');
        assert.equal(view.tone, 'unknown');
        assert.notEqual(view.label, '未予約');
    }
});

test('同一番組の複数予約は件数を残す', async () => {
    const u = await import('../../client/src/util/ToruDisplayUtil.mjs');
    assert.equal(u.toReservationView({ status: 'manual', reserveIds: [1, 2, 3] }).reserveCount, 3);
});

test('絞り込み条件と予約状態の対応', async () => {
    const u = await import('../../client/src/util/ToruDisplayUtil.mjs');
    assert.equal(u.reservationStatusMatchesFilter('recorded', 'reserved'), true);
    assert.equal(u.reservationStatusMatchesFilter('conflict', 'reserved'), false);
    assert.equal(u.reservationStatusMatchesFilter('skipped', 'skipped'), true);
    assert.equal(u.reservationStatusMatchesFilter('unreserved', 'unreserved'), true);
    assert.equal(u.reservationStatusMatchesFilter('unknown', 'unreserved'), false);
});

test('ダイアログの予約表示は正常予約・競合・スキップ・重複の ID だけ渡す', async () => {
    const u = await import('../../client/src/util/ToruDisplayUtil.mjs');
    assert.deepEqual(u.toDialogReserve({ status: 'manual', reserveIds: [7] }), { type: 'reserve', reserveId: 7 });
    assert.deepEqual(u.toDialogReserve({ status: 'rule', reserveIds: [7], ruleId: 3 }), {
        type: 'reserve',
        reserveId: 7,
        ruleId: 3,
    });
    assert.deepEqual(u.toDialogReserve({ status: 'conflict', reserveIds: [8] }), { type: 'conflict', reserveId: 8 });
    assert.deepEqual(u.toDialogReserve({ status: 'skipped', reserveIds: [8] }), { type: 'skip', reserveId: 8 });
    assert.deepEqual(u.toDialogReserve({ status: 'duplicate', reserveIds: [8] }), { type: 'overlap', reserveId: 8 });
    // 未確認・未予約・録画済みのみは予約表示を作らない
    assert.equal(u.toDialogReserve('unknown'), undefined);
    assert.equal(u.toDialogReserve({ status: 'unreserved' }), undefined);
    assert.equal(u.toDialogReserve({ status: 'recorded', recordedIds: [1] }), undefined);
});

test('録画時点のトル数は保存値だけを返し、未取得は null', async () => {
    const u = await import('../../client/src/util/ToruDisplayUtil.mjs');
    assert.deepEqual(u.getRecordedToruSnapshot({ toruCount: 0, toruHighlightBase: null, toruCapturedAt: 1700 }), {
        count: 0,
        highlightBase: null,
        capturedAt: 1700,
    });
    assert.equal(u.getRecordedToruSnapshot({ toruCount: null, toruHighlightBase: 10 }), null);
    assert.equal(u.getRecordedToruSnapshot({}), null);
    assert.equal(u.getRecordedToruSnapshot(null), null);
    assert.equal(u.getRecordedToruSnapshot({ toruCount: -1 }), null);
});
