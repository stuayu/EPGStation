'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { getHex, guideKey, guideDate } = require('../../dist/model/gguide/GGuideClient');
const { mergeGuide, guideSlot } = require('../../dist/model/gguide/GGuideMerge');
const { parseChannels, parseListings } = require('../../dist/model/gguide/GGuideParser');

test('Gガイドの鍵は16進文字列をバイト列に変換してからSHA-1を取る', () => {
    assert.deepEqual([...getHex('00ff8A')], [0, 255, 138]);
    assert.equal(guideKey('61', '6263'), 'a9993e364706816aba3e25717850c26c9cd0d89d');
    for (const invalid of ['a', 'zz', '', '00xx']) assert.throws(() => getHex(invalid));
    assert.equal(guideDate(Date.parse('2026-12-31T14:59:59Z')), '20261231');
    assert.equal(guideDate(Date.parse('2026-12-31T15:00:00Z')), '20270101');
});

test('EITと同一局・同時刻、補完同士の重複、放送終了済み、未登録局は統合しない', () => {
    const index = { 4: { 101: { id: 400101 }, 102: { id: 400102 } } };
    const channels = parseChannels(require('../fixtures/gguide/channels.json'), 'bsd');
    const [first, second] = parseListings(require('../fixtures/gguide/listings.json'));
    const snapshot = {
        channels,
        listings: [first, second, second, { ...first, gcn: '1202' }, { ...second, gcn: 'missing' }],
    };
    const occupied = new Set([guideSlot(400101, first.startAt)]);
    const merged = mergeGuide(index, snapshot, occupied, first.startAt);
    assert.deepEqual(
        merged.programs.map(({ mapping }) => [mapping.channelId, mapping.eid]),
        [
            [400101, '987655'],
            [400102, '987654'],
        ],
    );
    const [only] = mergeGuide(index, snapshot, new Set(), first.endAt, [400101]).programs;
    assert.equal(only.program.id, merged.programs[0].program.id);
    assert.ok(only.program.id < 0 && Number.isSafeInteger(only.program.id));
    assert.equal(only.program.eventId, -1);
    assert.equal(mergeGuide(index, snapshot, new Set(), second.endAt).programs.length, 0);
});

test('許可したGCN種別と間隔だけを設定でき、応答から欠けた局を識別する', () => {
    const { validateAppSettingValue } = require('../../dist/model/api/config/AppSettingSchema');
    const validate = gGuide => validateAppSettingValue('config', { gGuide });
    validate({ types: ['otd', 'bsd', 'cs1', 'cs2', 'b4k', 'cmc', 'jcn'], intervalMinutes: 15 });
    assert.throws(() => validate({ types: ['unknown'] }), /must be one of/);
    assert.throws(() => validate({ intervalMinutes: 14 }), /must be >= 15/);
    const skips = { channels: 0, listings: 0, details: 0, stations: [] };
    parseListings(require('../fixtures/gguide/listings.json'), ['1201', '1202', '1203'], skips);
    assert.ok(skips.stations.includes('1203'));
});

test('外部 eid は手動・リレー・ルール予約に使用しない', async () => {
    require('reflect-metadata');
    const Reservation = require('../../dist/model/operator/reservation/ReservationManageModel').default;
    const model = Object.create(Reservation.prototype);
    model.log = { system: { info() {}, error() {} } };
    model.reserveDB = { findProgramId: async () => [] };
    const guide = { id: -1, source: 'gguide' };
    const eit = { id: 11, source: null };
    model.programDB = { findId: async () => guide, findRule: async () => [guide, eit] };
    await assert.rejects(model.createManualReserveWithProgramId({ programId: -1 }), /ProgramIsNotFound/);
    await assert.rejects(model.createEventRelayReserve(-1, {}), /ProgramIsNotFound/);
    assert.deepEqual(await model.getRulePrograms({ id: 1 }, new Map()), [eit]);
});

test('補完番組は再放送の予約候補に出さず、指定されても話数を作る前に拒否する', async () => {
    require('reflect-metadata');
    const Missing = require('../../dist/model/api/series/MissingEpisodeApiModel').default;
    const Collection = require('../../dist/model/api/series/SeriesCollectionApiModel').default;
    const startAt = Date.now() + 3600000;
    const row = { channelId: 1, name: '試験番組 第2話', startAt, endAt: startAt + 1800000 };
    const guide = { ...row, id: -1, source: 'gguide' };
    const eit = { ...row, id: 11, source: null };
    const programDB = { findRule: async () => [guide, eit], findId: async () => guide };

    const collection = Object.create(Collection.prototype);
    collection.programDB = programDB;
    assert.deepEqual(
        (await collection.findFuturePrograms('試験番組')).map(p => p.id),
        [11],
    );

    const { parseSeriesInfo } = require('../../dist/model/series/SeriesNormalizer');
    const missing = Object.create(Missing.prototype);
    missing.programDB = programDB;
    missing.enabled = () => {};
    let created = 0;
    missing.seriesDB = {
        getSeries: async () => ({ id: 1 }),
        findEpisode: async () => null,
        createEpisode: async () => {
            created++;
            return { id: 1 };
        },
        saveReservationHint: async () => {},
    };
    missing.reserveApi = { add: async () => ({ reserveId: 1 }) };
    const candidates = await missing.searchFutureCandidates(
        { title: '試験番組', normalizedTitle: parseSeriesInfo(row.name).normalizedTitle },
        2,
    );
    assert.deepEqual(
        candidates.map(p => p.programId),
        [11],
    );
    await assert.rejects(missing.reserveProposal(1, 1, 2, -1), /ProgramIsNotFound/);
    assert.equal(created, 0);
});

test('放送時間未定の録画は、補完番組の開始時刻を次番組として終了予定に使わない', async () => {
    require('reflect-metadata');
    const Recorder = require('../../dist/model/operator/recording/RecorderModel').default;
    const now = Date.now();
    const run = async source => {
        const updates = [];
        const recorder = Object.create(Recorder.prototype);
        recorder.log = { system: { info() {}, error() {} } };
        recorder.reserve = {
            id: 1,
            channelId: 1,
            programId: 1,
            isTimeUndefined: true,
            startAt: now - 600000,
            endAt: now + 7200000,
            plannedEndAt: null,
        };
        recorder.configuration = { getConfig: () => ({}) };
        recorder.programDB = { findSchedule: async () => [{ startAt: now + 30000, source }] };
        recorder.reserveDB = { updatePlannedEndAt: async (_id, endAt) => updates.push(endAt) > 0 };
        await recorder.extendUndefinedDurationPlan();
        return updates.length;
    };
    assert.equal(await run(null), 1);
    assert.equal(await run('gguide'), 0);
});
