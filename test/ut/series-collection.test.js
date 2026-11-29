'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { buildSeriesCollection, pickReplacementCandidates } = require('../../dist/model/series/SeriesCollection');
const { parseSeriesInfo } = require('../../dist/model/series/SeriesNormalizer');

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-11-01T00:00:00+09:00');
const FILE_TS = [{ type: 'ts', width: 1920, height: 1080, bitRate: null }];

// SeriesDB.listRecorded() の 1 行 (話数 → 放送回の順で並ぶ)
const row = (recordedId, episodeNumber, { channelId = 1, startAt = 1000, season = 1, episodeId, broadcastId = null } = {}) => ({
    recordedId,
    channelId,
    channelName: 'テスト局',
    recordedTitle: 'テスト番組',
    startAt,
    endAt: startAt + 30 * 60 * 1000,
    episodeId: episodeNumber === null ? null : (episodeId ?? 100 + episodeNumber),
    seasonNumber: episodeNumber === null ? null : season,
    episodeNumber,
    episodeLabel: null,
    episodeTitle: null,
    broadcastSubTitle: null,
    episodeComment: null,
    episodeCommentSource: null,
    broadcastId,
    broadcastComment: null,
    airType: 'unknown',
    confidence: 1,
});
const ep = (id, episodeNumber, { season = 1, airedAt = null } = {}) => ({ id, seasonNumber: season, episodeNumber, airedAt });
const bc = (episodeId, startAt) => ({ episodeId, startAt });
// 保存先と品質 (recordingStatus の 1 件)
const status = (recordedId, quality = 'verified-normal', { playable = true } = {}) => [
    recordedId,
    { playable, qualityLevel: quality, videoFiles: playable ? FILE_TS : [] },
];
const build = options => buildSeriesCollection({ now: NOW, episodes: [], broadcasts: [], recordingStatus: new Map(), ...options });
const slotOf = (result, episodeNumber, season = 1) => result.slots.find(slot => slot.episodeNumber === episodeNumber && slot.seasonNumber === season);

test('正常な録画がある話数は saved になり、一覧での位置と再生候補の件数を持つ', () => {
    const result = build({
        rows: [row(1, 1)],
        episodes: [ep(101, 1)],
        recordingStatus: new Map([status(1)]),
    });
    const slot = slotOf(result, 1);
    assert.equal(slot.state, 'saved');
    assert.equal(slot.episodeId, 101);
    assert.equal(slot.recordedCount, 1);
    assert.equal(slot.playableCount, 1);
    assert.equal(slot.bestRecordedId, 1);
    assert.equal(slot.listIndex, 0);
    assert.equal(result.summary.normalEpisodes, 1);
});

test('録画ファイル数と話数を混同しない: 同じ話数の 2 録画 (各 2 ファイル) は 1 話で 2 録画と数える', () => {
    const twoFiles = [{ type: 'ts', width: 1920, height: 1080, bitRate: null }, { type: 'encoded', width: 1280, height: 720, bitRate: null }];
    const result = build({
        rows: [row(1, 1, { startAt: 1000 }), row(2, 1, { startAt: 2000 })],
        episodes: [ep(101, 1)],
        recordingStatus: new Map([
            [1, { playable: true, qualityLevel: 'verified-normal', videoFiles: twoFiles }],
            [2, { playable: true, qualityLevel: 'verified-normal', videoFiles: twoFiles }],
        ]),
    });
    assert.equal(result.summary.episodeCount, 1);
    assert.equal(result.summary.recordedCount, 2);
    assert.equal(result.summary.normalEpisodes, 1);
    assert.equal(slotOf(result, 1).recordedCount, 2);
    assert.equal(slotOf(result, 1).playableCount, 2);
});

test('録画はあるが最良候補も drop / scramble / 欠落なら quality-issue になり、理由を持つ', () => {
    for (const [quality, reasonPart] of [['drop-detected', 'ドロップ'], ['scramble-detected', 'スクランブル'], ['incomplete', '欠落']]) {
        const result = build({
            rows: [row(1, 2)],
            episodes: [ep(102, 2)],
            recordingStatus: new Map([status(1, quality)]),
        });
        const slot = slotOf(result, 2);
        assert.equal(slot.state, 'quality-issue', quality);
        assert.ok(slot.reasons[0].includes(reasonPart), `${quality}: ${slot.reasons[0]}`);
        assert.equal(result.summary.qualityIssueEpisodes, 1);
        assert.equal(result.summary.normalEpisodes, 0);
    }
});

test('品質異常の録画と正常な別放送回の録画があり正常側が最良なら alternative (正常話数に数える)', () => {
    const result = build({
        rows: [row(1, 2, { broadcastId: 10, startAt: 1000 }), row(2, 2, { broadcastId: 11, startAt: 9 * DAY })],
        episodes: [ep(102, 2)],
        recordingStatus: new Map([status(1, 'drop-detected'), status(2, 'verified-normal')]),
    });
    const slot = slotOf(result, 2);
    assert.equal(slot.state, 'alternative');
    assert.equal(slot.bestRecordedId, 2);
    assert.equal(slot.playableCount, 2);
    assert.equal(result.summary.normalEpisodes, 1);
    assert.equal(result.summary.qualityIssueEpisodes, 0);
});

test('品質異常の録画が正常な録画と同じ放送回なら alternative にせず saved のまま', () => {
    const result = build({
        rows: [row(1, 2, { broadcastId: 10 }), row(2, 2, { broadcastId: 10, startAt: 5000 })],
        episodes: [ep(102, 2)],
        recordingStatus: new Map([status(1, 'drop-detected'), status(2, 'verified-normal')]),
    });
    assert.equal(slotOf(result, 2).state, 'saved');
});

test('放送回 ID が無い録画は、同じ放送局で開始時刻が近ければ同じ放送とみなす', () => {
    const near = build({
        rows: [row(1, 2, { startAt: 1000 }), row(2, 2, { startAt: 1000 + 60 * 1000 })],
        episodes: [ep(102, 2)],
        recordingStatus: new Map([status(1, 'drop-detected'), status(2, 'verified-normal')]),
    });
    assert.equal(slotOf(near, 2).state, 'saved');
    const far = build({
        rows: [row(1, 2, { startAt: 1000 }), row(2, 2, { startAt: 1000 + 2 * 60 * 60 * 1000 })],
        episodes: [ep(102, 2)],
        recordingStatus: new Map([status(1, 'drop-detected'), status(2, 'verified-normal')]),
    });
    assert.equal(slotOf(far, 2).state, 'alternative');
});

test('未放送の話を欠番にしない: 総話数まで枠はあるが放送済みの根拠が無い話は missing にしない', () => {
    const episodes = Array.from({ length: 12 }, (_, i) => ep(101 + i, i + 1));
    const result = build({
        rows: [row(1, 1), row(2, 2), row(3, 3)],
        episodes,
        // 4 話目だけ未来の放送回がある。5 話目以降は放送予定も無い
        broadcasts: [bc(104, NOW + DAY)],
        recordingStatus: new Map([status(1), status(2), status(3)]),
        totalEpisodesBySeason: { 1: 12 },
    });
    assert.equal(slotOf(result, 4).state, 'not-aired');
    assert.ok(slotOf(result, 4).reasons[0].includes('まだ放送されていない'));
    for (let n = 5; n <= 12; n++) assert.equal(slotOf(result, n).state, 'unknown', `ep ${n}`);
    assert.equal(result.summary.missingEpisodes, 0);
    assert.equal(result.summary.notAiredEpisodes, 1);
    assert.equal(result.summary.unknownEpisodes, 8);
});

test('放送済みの話で録画が無いものは missing (放送回・話数の放送日時が過去、または後続話の録画あり)', () => {
    const episodes = Array.from({ length: 8 }, (_, i) => ep(101 + i, i + 1));
    const result = build({
        rows: [row(1, 1), row(2, 2), row(5, 5)],
        episodes,
        broadcasts: [bc(104, NOW - 3 * DAY), bc(106, NOW - 1 * DAY), bc(107, NOW + 2 * DAY)],
        recordingStatus: new Map([status(1), status(2), status(5)]),
        totalEpisodesBySeason: { 1: 8 },
    });
    // 4: 放送回の放送日時が過去 / 3: 録画が無く根拠も無いが後続 (5 話) の録画がある
    assert.equal(slotOf(result, 4).state, 'missing');
    assert.equal(slotOf(result, 3).state, 'missing');
    assert.ok(slotOf(result, 3).reasons.some(text => text.includes('後続')));
    // 6: 放送済み / 7: 放送予定のみ / 8: 根拠なし
    assert.equal(slotOf(result, 6).state, 'missing');
    assert.equal(slotOf(result, 7).state, 'not-aired');
    assert.equal(slotOf(result, 8).state, 'unknown');
    assert.equal(result.summary.missingEpisodes, 3);
});

test('話数の放送日時 (airedAt) も放送済み・放送予定の根拠になる', () => {
    const result = build({
        rows: [row(1, 1)],
        episodes: [ep(101, 1), ep(102, 2, { airedAt: NOW - DAY }), ep(103, 3, { airedAt: NOW + DAY })],
        recordingStatus: new Map([status(1)]),
        totalEpisodesBySeason: { 1: 3 },
    });
    assert.equal(slotOf(result, 2).state, 'missing');
    assert.equal(slotOf(result, 3).state, 'not-aired');
});

test('総話数が不明なら欠番は既知の録画の範囲の内側だけで、それより先の話は作らない', () => {
    const result = build({
        rows: [row(1, 1), row(2, 2), row(4, 4)],
        episodes: [ep(101, 1), ep(102, 2), ep(104, 4)],
        recordingStatus: new Map([status(1), status(2), status(4)]),
        totalEpisodesBySeason: undefined,
    });
    assert.deepEqual(result.slots.map(slot => slot.episodeNumber), [1, 2, 3, 4]);
    assert.equal(slotOf(result, 3).state, 'missing');
    assert.equal(result.summary.episodeCount, 4);
});

test('話数が不明な録画は最後に 1 枠 (unknown) としてまとめ、一覧の末尾の位置を持つ', () => {
    const result = build({
        rows: [row(1, 1), row(9, null)],
        episodes: [ep(101, 1)],
        recordingStatus: new Map([status(1), status(9)]),
    });
    const last = result.slots[result.slots.length - 1];
    assert.equal(last.episodeNumber, null);
    assert.equal(last.seasonNumber, null);
    assert.equal(last.state, 'unknown');
    assert.equal(last.listIndex, 1);
    assert.equal(result.summary.episodeCount, 1);
    assert.equal(result.summary.unknownEpisodes, 1);
});

test('紐付く録画の保存先が無い話は再生候補に数えず、欠番として扱える根拠で判定する', () => {
    const result = build({
        rows: [row(1, 1), row(2, 2)],
        episodes: [ep(101, 1), ep(102, 2)],
        broadcasts: [bc(101, NOW - DAY)],
        recordingStatus: new Map([status(1, 'verified-normal', { playable: false }), status(2)]),
        totalEpisodesBySeason: { 1: 2 },
    });
    const slot = slotOf(result, 1);
    assert.equal(slot.state, 'missing');
    assert.equal(slot.recordedCount, 1);
    assert.equal(slot.playableCount, 0);
    assert.equal(slot.bestRecordedId, null);
    assert.ok(slot.reasons.some(text => text.includes('保存先')));
});

test('一覧の位置は録画のある話数の出現順になり、録画の無い話数は null になる', () => {
    const result = build({
        rows: [row(1, 1), row(2, 2), row(3, 3)],
        episodes: [ep(101, 1), ep(102, 2), ep(103, 3), ep(104, 4)],
        recordingStatus: new Map([status(1), status(2), status(3)]),
        totalEpisodesBySeason: { 1: 4 },
    });
    assert.deepEqual([1, 2, 3].map(n => slotOf(result, n).listIndex), [0, 1, 2]);
    assert.equal(slotOf(result, 4).listIndex, null);
    assert.equal(slotOf(result, 4).episodeId, 104);
});

test('枠の上限を超えたら切り詰めて truncated を立て、集計は切り詰め前の全体で数える', () => {
    const episodes = Array.from({ length: 10 }, (_, i) => ep(101 + i, i + 1));
    const result = build({
        rows: [row(1, 1), row(99, null)],
        episodes,
        recordingStatus: new Map([status(1), status(99)]),
        totalEpisodesBySeason: { 1: 10 },
        maxSlots: 5,
    });
    assert.equal(result.truncated, true);
    assert.equal(result.slots.length, 5);
    // 話数不明の枠は上限に関係なく残る
    assert.equal(result.slots[result.slots.length - 1].episodeNumber, null);
    assert.equal(result.summary.episodeCount, 10);
    assert.equal(result.summary.normalEpisodes, 1);
    assert.equal(result.summary.unknownEpisodes, 10);
});

test('同じ話数に録画が複数ある話数は重複として数える (SeriesContinuity と同じ数え方)', () => {
    const result = build({
        rows: [row(1, 1, { channelId: 1 }), row(2, 1, { channelId: 2 }), row(3, 2, { channelId: 1 })],
        episodes: [ep(101, 1), ep(102, 2)],
        recordingStatus: new Map([status(1), status(2), status(3)]),
    });
    assert.equal(result.summary.duplicateEpisodeCount, 1);
});

test('シーズンが違えば同じ話数番号でも別の枠になる', () => {
    const result = build({
        rows: [row(1, 1, { season: 1 }), row(2, 1, { season: 2, episodeId: 201 })],
        episodes: [ep(101, 1, { season: 1 }), ep(201, 1, { season: 2 })],
        recordingStatus: new Map([status(1), status(2)]),
    });
    assert.equal(slotOf(result, 1, 1).recordedCount, 1);
    assert.equal(slotOf(result, 1, 2).recordedCount, 1);
    assert.equal(result.summary.episodeCount, 2);
});

test('再放送候補は未来の番組・同じ作品・同じ話数だけを開始時刻順に返す', () => {
    const title = parseSeriesInfo('テスト作品 #3 サブ').normalizedTitle;
    const programs = [
        { id: 1, channelId: 10, name: 'テスト作品 #3 サブ', startAt: NOW + 2 * DAY, endAt: NOW + 2 * DAY + 1800000 },
        { id: 2, channelId: 11, name: 'テスト作品 #3 サブ', startAt: NOW - DAY, endAt: NOW - DAY + 1800000 },
        { id: 3, channelId: 12, name: '別の作品 #3 サブ', startAt: NOW + DAY, endAt: NOW + DAY + 1800000 },
        { id: 4, channelId: 13, name: 'テスト作品 #4 サブ', startAt: NOW + DAY, endAt: NOW + DAY + 1800000 },
        { id: 5, channelId: 14, name: 'テスト作品 #3 サブ', startAt: NOW + DAY, endAt: NOW + DAY + 1800000 },
    ];
    const picked = pickReplacementCandidates(programs, title, 3, NOW);
    assert.deepEqual(picked.map(item => item.programId), [5, 1]);
    assert.deepEqual(Object.keys(picked[0]).sort(), ['channelId', 'endAt', 'name', 'programId', 'startAt']);
});

test('同じ入力なら判定結果は決まっている (時刻を引数で受けるため再現できる)', () => {
    const input = {
        rows: [row(1, 1), row(2, 3)],
        episodes: [ep(101, 1), ep(103, 3)],
        broadcasts: [bc(102, NOW + DAY)],
        recordingStatus: new Map([status(1), status(2)]),
        totalEpisodesBySeason: { 1: 3 },
    };
    assert.deepEqual(build(input), build(input));
});

test('品質を判定できない録画は unknown とする', () => {
    const result = build({ rows: [row(1, 1)], recordingStatus: new Map([status(1, 'unknown')]) });
    assert.equal(slotOf(result, 1).state, 'unknown');
});

test('後続話が録画済みでも明示的な未来の放送予定を優先する', () => {
    const result = build({ rows: [row(3, 3)], episodes: [ep(102, 2, { airedAt: NOW + DAY })], recordingStatus: new Map([status(3)]) });
    assert.equal(slotOf(result, 2).state, 'not-aired');
});

test('総話数だけ既知のシーズンにも unknown の枠を作る', () => {
    const result = build({ rows: [], totalEpisodesBySeason: { 1: 2 } });
    assert.equal(result.slots.length, 2);
    assert.ok(result.slots.every(slot => slot.state === 'unknown'));
});

test('再放送候補は別シーズンの同じ話数を含めない', () => {
    const programs = [{ id: 1, channelId: 1, name: 'テスト作品 #3', startAt: NOW + DAY, endAt: NOW + 2 * DAY }];
    const title = parseSeriesInfo(programs[0].name).normalizedTitle;
    assert.equal(pickReplacementCandidates(programs, title, 3, NOW, 2).length, 0);
});

test('異常録画と品質不明の録画だけでは話数の品質は unknown', () => {
    const result = build({ rows: [row(1, 1), row(2, 1)], recordingStatus: new Map([status(1, 'drop-detected'), status(2, 'unknown')]) });
    assert.equal(slotOf(result, 1).state, 'unknown');
});
