'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { detectNewPrograms, NEW_PROGRAM_WINDOW_MS, NEW_PROGRAM_LOOKBACK_MS } = require('../../dist/model/series/NewProgramDetector');

const NOW = Date.parse('2026-12-29T12:00:00+09:00');
const HOUR = 60 * 60 * 1000;
const names = new Map([[1000, 'テレビA']]);

const program = (programId, name, startAt, channelId = 1000) => ({
    programId,
    channelId,
    name,
    startAt,
    endAt: startAt + HOUR / 2,
});
const broadcast = (seriesId, seriesTitle, startAt, airType = 'first', channelId = 1000) => ({
    seriesId,
    seriesTitle,
    channelId,
    startAt,
    airType,
});

test('番組表の [新] 記号の番組を候補にし、表示名は記号を除いた名前にする', () => {
    const result = detectNewPrograms({
        now: NOW,
        programs: [program(1, '[新] 作品W', NOW + HOUR)],
        broadcasts: [],
        channelNames: names,
    });
    assert.equal(result.length, 1);
    assert.equal(result[0].title, '作品W');
    assert.equal(result[0].keyword, '作品W');
    assert.deepEqual(result[0].sources, ['marker']);
    assert.equal(result[0].programId, 1);
    assert.equal(result[0].channelName, 'テレビA');
    assert.equal(result[0].seriesId, null);
});

test('同じ作品の複数話は 1 件にまとめ、最も早い放送を代表にする', () => {
    const result = detectNewPrograms({
        now: NOW,
        programs: [
            program(2, '[新] 作品X', NOW + 3 * HOUR),
            program(3, '[新] 作品X', NOW + 2 * HOUR),
        ],
        broadcasts: [],
        channelNames: names,
    });
    assert.equal(result.length, 1);
    assert.equal(result[0].startAt, NOW + 2 * HOUR);
    assert.equal(result[0].programId, 3);
});

test('記号の無い番組と再放送は候補にしない', () => {
    const result = detectNewPrograms({
        now: NOW,
        programs: [program(4, '通常の番組', NOW + HOUR)],
        broadcasts: [broadcast(10, '再放送の作品', NOW + HOUR, 'rerun')],
        channelNames: names,
    });
    assert.deepEqual(result, []);
});

test('しょぼいカレンダーの初回放送を候補にし、シリーズ ID を付ける', () => {
    const result = detectNewPrograms({
        now: NOW,
        programs: [],
        broadcasts: [broadcast(10, '作品Y', NOW + HOUR)],
        channelNames: names,
    });
    assert.equal(result.length, 1);
    assert.equal(result[0].seriesId, 10);
    assert.equal(result[0].title, '作品Y');
    assert.deepEqual(result[0].sources, ['syobocal']);
});

test('番組表と初回放送が同じ作品なら 1 件にまとめ、両方の出所とシリーズ ID を持つ', () => {
    const result = detectNewPrograms({
        now: NOW,
        programs: [program(5, '[新] 作品Z', NOW + 2 * HOUR)],
        broadcasts: [broadcast(11, '作品Z', NOW + 3 * HOUR)],
        channelNames: names,
    });
    assert.equal(result.length, 1);
    assert.equal(result[0].seriesId, 11);
    assert.deepEqual(result[0].sources.slice().sort(), ['marker', 'syobocal']);
    assert.equal(result[0].startAt, NOW + 2 * HOUR);
});

test('時間窓の外 (過去・7 日より先) は候補にしない。直前に始まった番組は残す', () => {
    const result = detectNewPrograms({
        now: NOW,
        programs: [
            program(6, '[新] 過去', NOW - NEW_PROGRAM_LOOKBACK_MS - HOUR),
            program(7, '[新] 直前に開始', NOW - NEW_PROGRAM_LOOKBACK_MS + HOUR),
            program(8, '[新] 遠い先', NOW + NEW_PROGRAM_WINDOW_MS + HOUR),
        ],
        broadcasts: [],
        channelNames: names,
    });
    assert.deepEqual(
        result.map(x => x.title),
        ['直前に開始'],
    );
});

test('局名が引けないときは channelName を null にし、局の ID は保つ', () => {
    const result = detectNewPrograms({
        now: NOW,
        programs: [program(9, '[新] 局不明', NOW + HOUR, 9999)],
        broadcasts: [],
        channelNames: names,
    });
    assert.equal(result[0].channelId, 9999);
    assert.equal(result[0].channelName, null);
});

test('開始時刻の早い順に並ぶ', () => {
    const result = detectNewPrograms({
        now: NOW,
        programs: [program(12, '[新] 後', NOW + 3 * HOUR), program(13, '[新] 先', NOW + HOUR)],
        broadcasts: [],
        channelNames: names,
    });
    assert.deepEqual(
        result.map(x => x.title),
        ['先', '後'],
    );
});
