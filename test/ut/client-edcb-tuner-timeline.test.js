'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const { loadClientTs } = require('../support/clientTsLoader');

const util = loadClientTs(path.resolve(__dirname, '../../client/src/util/EdcbTunerTimelineUtil.ts'));

// ローカル時刻で組み立てるため実行環境のタイムゾーンに依存しない
const at = (year, month, day, hour, minute) => new Date(year, month - 1, day, hour, minute, 0, 0).getTime();

const HOUR = 3600000;

const reserve = (id, startAt, endAt, extra = {}) => ({
    reserveId: id,
    title: `番組${id}`,
    startAt,
    endAt,
    stationName: `局${id}`,
    enabled: true,
    overlapMode: 0,
    ...extra,
});

const tuner = (id, name, reserves = [], inUse = false) => ({
    tunerId: id,
    name,
    reserveCount: reserves.length,
    inUse,
    reserves,
});

// ---------------------------------------------------------------------------
// groupEdcbTuners
// ---------------------------------------------------------------------------

test('groupEdcbTuners は BonDriver 名ごとにまとめ、名前は接頭辞と .dll を除いた形にする', () => {
    const groups = util.groupEdcbTuners([tuner(1, 'BonDriver_NetworkProxy_00_Fukushima.dll')]);
    assert.equal(groups.length, 1);
    assert.equal(groups[0].name, 'NetworkProxy_00_Fukushima');

    // 接頭辞・拡張子の欠片が無くても元の名前を残す
    assert.equal(util.groupEdcbTuners([tuner(1, 'BonDriver_Foo')])[0].name, 'Foo');
    assert.equal(util.groupEdcbTuners([tuner(1, 'Foo.dll')])[0].name, 'Foo');
    assert.equal(util.groupEdcbTuners([tuner(1, 'Bar')])[0].name, 'Bar');
});

test('groupEdcbTuners は同じ名のチューナーを 1 グループにし、台数・使用中・予約・重なりを集計する', () => {
    const now = at(2026, 11, 3, 10, 0);
    const tuners = [
        tuner(1, 'BonDriver_NetworkProxy_00_Fukushima.dll', [
            reserve(11, now + HOUR, now + 2 * HOUR),
            reserve(12, now + 3 * HOUR, now + 4 * HOUR, { overlapMode: 1 }), // 一部のみ録画
        ], true),
        tuner(2, 'BonDriver_MirakuiServer.dll', [], false),
        tuner(3, 'BonDriver_NetworkProxy_00_Fukushima.dll', [
            reserve(13, now + 5 * HOUR, now + 6 * HOUR, { overlapMode: 2 }), // 録画不可
        ], false),
    ];

    const groups = util.groupEdcbTuners(tuners);
    assert.equal(groups.length, 2);

    // 名前の昇順 (MirakuiServer < NetworkProxy_00_Fukushima)
    assert.equal(groups[0].name, 'MirakuiServer');
    assert.deepEqual(groups[0].tuners.map(item => item.tunerId), [2]);
    assert.equal(groups[0].total, 1);
    assert.equal(groups[0].inUseCount, 0);
    assert.equal(groups[0].reserveCount, 0);
    assert.equal(groups[0].problemCount, 0);

    assert.equal(groups[1].name, 'NetworkProxy_00_Fukushima');
    // tuners は元の順
    assert.deepEqual(groups[1].tuners.map(item => item.tunerId), [1, 3]);
    assert.equal(groups[1].total, 2);
    assert.equal(groups[1].inUseCount, 1);
    assert.equal(groups[1].reserveCount, 3);
    // overlapMode が 1 か 2 の予約数
    assert.equal(groups[1].problemCount, 2);
});

test('groupEdcbTuners は空配列に対して空配列を返す', () => {
    assert.deepEqual(util.groupEdcbTuners([]), []);
});

// ---------------------------------------------------------------------------
// buildEdcbTimelineBars
// ---------------------------------------------------------------------------

test('buildEdcbTimelineBars は範囲内の予約を左端 0%・右端 100% の座標にする', () => {
    const now = at(2026, 11, 3, 10, 0);
    const t = tuner(1, 'BonDriver_A.dll', [
        reserve(1, now + HOUR, now + 3 * HOUR), // 1〜3 時間目 → left 1/24, width 2/24
        reserve(2, now - 2 * HOUR, now + HOUR), // 左ではみ出し → left 0, width 1/24
        reserve(3, now + 23 * HOUR, now + 26 * HOUR), // 右ではみ出し → 右端で切り詰め
    ]);

    const bars = util.buildEdcbTimelineBars(t, now, 24);
    assert.equal(bars.length, 3);

    assert.ok(Math.abs(bars[0].leftPercent - (1 / 24) * 100) < 1e-9);
    assert.ok(Math.abs(bars[0].widthPercent - (2 / 24) * 100) < 1e-9);

    assert.equal(bars[1].leftPercent, 0);
    assert.ok(Math.abs(bars[1].widthPercent - (1 / 24) * 100) < 1e-9);

    assert.ok(Math.abs(bars[2].leftPercent - (23 / 24) * 100) < 1e-9);
    assert.ok(Math.abs(bars[2].widthPercent - (1 / 24) * 100) < 1e-9);
    assert.ok(bars[2].leftPercent + bars[2].widthPercent <= 100 + 1e-9);
});

test('buildEdcbTimelineBars は範囲外の予約を除き、極端に短いバーも最低 0.8% の幅を持つ', () => {
    const now = at(2026, 11, 3, 10, 0);
    const rangeEnd = now + 24 * HOUR;
    const t = tuner(1, 'BonDriver_A.dll', [
        reserve(1, now - 5 * HOUR, now - HOUR), // 完全に前 → 除かれる
        reserve(2, rangeEnd + HOUR, rangeEnd + 2 * HOUR), // 完全に後 → 除かれる
        reserve(3, now, now + 60000), // 1 分 → 最低幅
    ]);

    const bars = util.buildEdcbTimelineBars(t, now, 24);
    assert.deepEqual(bars.map(bar => bar.reserveId), [3]);
    assert.equal(bars[0].leftPercent, 0);
    assert.equal(bars[0].widthPercent, 0.8);
});

test('buildEdcbTimelineBars の kind は無効が最優先で、次に一部録画・チューナー不足', () => {
    const now = at(2026, 11, 3, 10, 0);
    const t = tuner(1, 'BonDriver_A.dll', [
        reserve(1, now + HOUR, now + 2 * HOUR, { enabled: false, overlapMode: 2 }), // disabled
        reserve(2, now + 2 * HOUR, now + 3 * HOUR, { enabled: false, overlapMode: 1 }), // disabled が優先
        reserve(3, now + 3 * HOUR, now + 4 * HOUR, { overlapMode: 1 }), // partial
        reserve(4, now + 4 * HOUR, now + 5 * HOUR, { overlapMode: 2 }), // conflict
        reserve(5, now + 5 * HOUR, now + 6 * HOUR), // normal
    ]);

    const bars = util.buildEdcbTimelineBars(t, now, 24);
    assert.deepEqual(bars.map(bar => bar.kind), ['disabled', 'disabled', 'partial', 'conflict', 'normal']);
});

test('buildEdcbTimelineBars は予約の識別情報と元の時刻を持ち、範囲が非正なら空', () => {
    const now = at(2026, 11, 3, 10, 0);
    const startAt = now - HOUR;
    const endAt = now + 2 * HOUR;
    const t = tuner(1, 'BonDriver_A.dll', [reserve(7, startAt, endAt, { title: 'テスト', stationName: 'NHK' })]);

    const bars = util.buildEdcbTimelineBars(t, now, 24);
    assert.equal(bars.length, 1);
    assert.equal(bars[0].reserveId, 7);
    assert.equal(bars[0].title, 'テスト');
    assert.equal(bars[0].stationName, 'NHK');
    assert.equal(bars[0].startAt, startAt); // 切り詰め前の元の時刻
    assert.equal(bars[0].endAt, endAt);

    assert.deepEqual(util.buildEdcbTimelineBars(t, now, 0), []);
    assert.deepEqual(util.buildEdcbTimelineBars(t, now, -1), []);
});

// ---------------------------------------------------------------------------
// buildEdcbTimelineTicks
// ---------------------------------------------------------------------------

test('buildEdcbTimelineTicks は 12 時間以下で 1 時間ごとの毎時 0 分を返す', () => {
    const now = at(2026, 11, 3, 10, 30);
    const ticks = util.buildEdcbTimelineTicks(now, 12);

    const labels = ticks.map(tick => tick.label);
    assert.deepEqual(labels, ['11:00', '12:00', '13:00', '14:00', '15:00', '16:00', '17:00', '18:00', '19:00', '20:00', '21:00', '22:00']);

    // 最初の目盛は 11:00。左端からの距離は 30 分 / 12 時間
    assert.ok(Math.abs(ticks[0].leftPercent - (0.5 / 12) * 100) < 1e-9);
    // 左から右へ単調増加で範囲内
    for (let i = 1; i < ticks.length; i++) assert.ok(ticks[i].leftPercent > ticks[i - 1].leftPercent);
    assert.ok(ticks[ticks.length - 1].leftPercent <= 100);
});

test('buildEdcbTimelineTicks は 24 時間以下で 3 時間ごと、それより大きければ 6 時間ごと', () => {
    const now = at(2026, 11, 3, 10, 30);

    const ticks24 = util.buildEdcbTimelineTicks(now, 24);
    assert.deepEqual(ticks24.map(tick => tick.label), ['11:00', '14:00', '17:00', '20:00', '23:00', '02:00', '05:00', '08:00']);

    const ticks48 = util.buildEdcbTimelineTicks(now, 48);
    assert.deepEqual(ticks48.map(tick => tick.label), ['11:00', '17:00', '23:00', '05:00', '11:00', '17:00', '23:00', '05:00']);
});

test('buildEdcbTimelineTicks は現在がちょうど毎時 0 分のとき左端 (0%) から含む', () => {
    const now = at(2026, 11, 3, 10, 0);
    const ticks = util.buildEdcbTimelineTicks(now, 12);

    assert.equal(ticks[0].label, '10:00');
    assert.equal(ticks[0].leftPercent, 0);
    assert.equal(ticks[1].label, '11:00');
});

// ---------------------------------------------------------------------------
// describeEdcbTimelineBar
// ---------------------------------------------------------------------------

test('describeEdcbTimelineBar は MM/DD HH:MM〜HH:MM 番組名 (局名) を 0 埋めで出す', () => {
    const bar = {
        startAt: at(2026, 12, 9, 20, 0),
        endAt: at(2026, 12, 9, 21, 30),
        title: 'ニュース',
        stationName: 'FNN',
    };
    assert.equal(util.describeEdcbTimelineBar(bar), '12/09 20:00〜21:30 ニュース (FNN)');

    // 月・日・時・分は 0 埋め
    const padded = {
        startAt: at(2026, 1, 5, 9, 5),
        endAt: at(2026, 1, 5, 10, 0),
        title: 'T',
        stationName: 'S',
    };
    assert.equal(util.describeEdcbTimelineBar(padded), '01/05 09:05〜10:00 T (S)');
});

test('describeEdcbTimelineBar は局名が空なら括弧を付けない', () => {
    const bar = {
        startAt: at(2026, 12, 9, 20, 0),
        endAt: at(2026, 12, 9, 21, 30),
        title: 'ニュース',
        stationName: '',
    };
    assert.equal(util.describeEdcbTimelineBar(bar), '12/09 20:00〜21:30 ニュース');
});
