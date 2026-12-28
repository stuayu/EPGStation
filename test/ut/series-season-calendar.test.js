'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const {
    broadcastSlot,
    buildSeasonCalendar,
    pickPrimaryBroadcast,
    seasonOf,
} = require('../../dist/model/series/SeasonCalendar');

const jst = s => Date.parse(`${s}+09:00`);
const CH_A = 1000;
const CH_B = 2000;
const names = new Map([
    [CH_A, 'テレビA'],
    [CH_B, 'テレビB'],
]);
const series = (seriesId, title, extra = {}) => ({
    seriesId,
    title,
    titleKana: null,
    recordedCount: 0,
    missingEpisodeCount: 0,
    hasImage: false,
    ...extra,
});
const bc = (seriesId, channelId, startAt, airType = 'first') => ({ seriesId, channelId, startAt, airType });

// 2026-10-03 は土曜、2026-10-04 は日曜、2026-10-05 は月曜 (JST)

test('深夜の放送は前日の曜日の 24 時台以降として扱う (日曜 0:30 → 土曜 24:30)', () => {
    assert.deepEqual(broadcastSlot(jst('2026-10-04T00:30:00')), { weekday: 5, timeLabel: '24:30' });
});

test('土曜 23:30 は土曜の 23 時台のまま', () => {
    assert.deepEqual(broadcastSlot(jst('2026-10-03T23:30:00')), { weekday: 5, timeLabel: '23:30' });
});

test('05:00 ちょうどは当日の曜日の 5 時台 (放送日の切り替え)', () => {
    assert.deepEqual(broadcastSlot(jst('2026-10-05T05:00:00')), { weekday: 0, timeLabel: '05:00' });
});

test('04:59 は前日の 28 時台 (月曜 4:59 → 日曜 28:59)', () => {
    assert.deepEqual(broadcastSlot(jst('2026-10-05T04:59:00')), { weekday: 6, timeLabel: '28:59' });
});

test('日曜 5:00 は日曜の 5 時台 (土曜の 29 時台は作らない)', () => {
    assert.deepEqual(broadcastSlot(jst('2026-10-04T05:00:00')), { weekday: 6, timeLabel: '05:00' });
});

test('クールは 1・4・7・10 月で区切り、JST の月で判定する', () => {
    assert.deepEqual(seasonOf(jst('2026-03-31T23:59:00')), { seasonYear: 2026, seasonName: 'WINTER' });
    assert.deepEqual(seasonOf(jst('2026-04-01T00:00:00')), { seasonYear: 2026, seasonName: 'SPRING' });
    assert.deepEqual(seasonOf(jst('2026-07-01T00:00:00')), { seasonYear: 2026, seasonName: 'SUMMER' });
    assert.deepEqual(seasonOf(jst('2026-10-01T00:00:00')), { seasonYear: 2026, seasonName: 'AUTUMN' });
    // UTC では 3 月 31 日でも JST では 4 月 1 日
    assert.deepEqual(seasonOf(Date.parse('2026-03-31T16:00:00Z')), { seasonYear: 2026, seasonName: 'SPRING' });
    assert.deepEqual(seasonOf(jst('2027-01-01T00:00:00')), { seasonYear: 2027, seasonName: 'WINTER' });
});

test('代表の放送は初回放送を優先する (再放送が多くても初回の組を採る)', () => {
    const picked = pickPrimaryBroadcast([
        bc(1, CH_B, jst('2026-10-07T00:30:00'), 'rerun'),
        bc(1, CH_B, jst('2026-10-14T00:30:00'), 'rerun'),
        bc(1, CH_A, jst('2026-10-05T10:00:00'), 'first'),
    ]);
    assert.equal(picked.channelId, CH_A);
    assert.equal(picked.weekday, 0);
});

test('代表の放送は初回の中で件数が多い (局・曜日・時刻) の組を採る', () => {
    const picked = pickPrimaryBroadcast([
        bc(1, CH_A, jst('2026-10-05T10:00:00')),
        bc(1, CH_B, jst('2026-10-12T10:00:00')),
        bc(1, CH_B, jst('2026-10-19T10:00:00')),
    ]);
    assert.equal(picked.channelId, CH_B);
});

test('初回が無ければ再放送・遅れ放送を含めて選ぶ', () => {
    const picked = pickPrimaryBroadcast([bc(1, CH_B, jst('2026-10-07T00:30:00'), 'delayed')]);
    assert.equal(picked.channelId, CH_B);
});

test('放送予定が無いシリーズは null', () => {
    assert.equal(pickPrimaryBroadcast([]), null);
});

test('局が特定できない・放送予定が無いシリーズは局不明にまとめ、取り違えない', () => {
    const result = buildSeasonCalendar(
        [series(1, 'A 番組'), series(2, 'B 番組'), series(3, '未知局の番組')],
        [bc(1, CH_A, jst('2026-10-05T10:00:00')), bc(3, 9999, jst('2026-10-05T10:00:00'))],
        names,
    );
    assert.deepEqual(
        result.days[0].entries.map(e => e.seriesId),
        [1],
    );
    assert.deepEqual(
        result.unknownChannel.map(e => e.seriesId).sort(),
        [2, 3],
    );
    const unknownNoSchedule = result.unknownChannel.find(e => e.seriesId === 2);
    assert.equal(unknownNoSchedule.weekday, null);
    assert.equal(unknownNoSchedule.channelName, null);
    const unknownChannel = result.unknownChannel.find(e => e.seriesId === 3);
    assert.equal(unknownChannel.channelId, null);
    assert.equal(unknownChannel.weekday, 0);
});

test('曜日ごとに 7 件返し、時刻の昇順 (深夜は 24 時台以降) で並べる', () => {
    const result = buildSeasonCalendar(
        [series(1, '深夜'), series(2, '夕方'), series(3, '月曜の夜')],
        [
            bc(1, CH_A, jst('2026-10-04T00:30:00')), // 土曜 24:30
            bc(2, CH_A, jst('2026-10-03T18:00:00')), // 土曜 18:00
            bc(3, CH_B, jst('2026-10-05T23:00:00')), // 月曜 23:00
        ],
        names,
    );
    assert.equal(result.days.length, 7);
    assert.deepEqual(result.days.map(d => d.weekday), [0, 1, 2, 3, 4, 5, 6]);
    assert.deepEqual(result.days[5].entries.map(e => e.seriesId), [2, 1]);
    assert.deepEqual(result.days[0].entries.map(e => e.seriesId), [3]);
    assert.equal(result.days[5].entries[1].timeLabel, '24:30');
    assert.equal(result.days[5].entries[1].channelName, 'テレビA');
});

test('録画数・欠番数・画像の有無は入力どおりに載せる', () => {
    const result = buildSeasonCalendar(
        [series(1, 'X', { recordedCount: 5, missingEpisodeCount: 2, hasImage: true })],
        [bc(1, CH_A, jst('2026-10-05T10:00:00'))],
        names,
    );
    const e = result.days[0].entries[0];
    assert.equal(e.recordedCount, 5);
    assert.equal(e.missingEpisodeCount, 2);
    assert.equal(e.hasImage, true);
});
