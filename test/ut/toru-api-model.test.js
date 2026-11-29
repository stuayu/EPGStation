'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
require('reflect-metadata');
const ToruApiModel = require('../../dist/model/api/toru/ToruApiModel').default;

const NOW = Date.now();
const program = (id, channelId, networkId, genre1 = 1) => ({
    id, channelId, networkId, serviceId: id + 10, eventId: id + 20, startAt: NOW + 60_000 * id,
    endAt: NOW + 3_600_000, isFree: true, genre1, genre2: null, genre3: null,
});
const snapshot = {
    schemaVersion: 1, updatedAt: NOW, rangeStart: new Date(NOW).toISOString(), rangeDays: 8, regions: [23],
    regionalRecords: [], statistics: {},
    programCounts: {
        1: { count: 100, highlightBase: 10, ratio: 10, popularityLevel: 'festival', regions: [23], updatedAt: NOW },
        2: { count: 30, highlightBase: 10, ratio: 3, popularityLevel: 'many', regions: [23], updatedAt: NOW },
    },
};

function createModel(recordedRows = [], reserveRows = [{ id: 8, programId: 1, ruleId: null, isConflict: false, isSkip: false }]) {
    const programs = [program(1, 101, 0x7880), program(2, 202, 0x0004)];
    const reserveCalls = [];
    const toru = { snapshot: () => snapshot, restoreCache: () => false };
    const manager = {
        status: () => ({ enabled: true, updatedAt: NOW, stale: false, expiresAt: NOW + 86_400_000, regions: [23], refreshing: false, lastError: null }),
        refreshManually: async () => true,
    };
    const programDB = { findIds: async ids => programs.filter(row => ids.includes(row.id)), findAll: async () => programs };
    const channelDB = { findAll: async () => [{ id: 101, channelType: 'GR' }, { id: 202, channelType: 'BS' }] };
    const reserveDB = { findProgramIds: async ids => { reserveCalls.push(ids); return reserveRows; } };
    const recordedDB = { findProgramIds: async () => recordedRows };
    const schedules = { getSchedule: async id => ({ id, startAt: NOW + id * 60_000, endAt: NOW + 3_600_000, channelId: id === 1 ? 101 : 202 }) };
    return { model: new ToruApiModel(toru, manager, programDB, channelDB, reserveDB, recordedDB, schedules), reserveCalls };
}

test('トル数一覧は地域・放送グループで絞り、0を有効値として返す', async () => {
    const { model } = createModel();
    const result = await model.counts(undefined, 23, 1);
    assert.equal(result.items.length, 1);
    assert.equal(result.items[0].programId, 1);
    assert.equal(result.items[0].count, 100);
    assert.equal(result.items[0].stale, false);
});

test('ランキングは予約情報を一括取得し、人気度順で絞り込み後にページを返す', async () => {
    const { model, reserveCalls } = createModel();
    const result = await model.ranking({ range: 86_400_000, groupId: 1, offset: 0, limit: 20 });
    assert.equal(result.total, 1);
    assert.equal(result.items[0].program.id, 1);
    assert.equal(result.items[0].reservation.status, 'manual');
    assert.deepEqual(reserveCalls, [[1]]);
});

test('トル数一覧は指定番組 ID に限定して返す', async () => {
    const { model } = createModel();
    const result = await model.counts([2]);
    assert.deepEqual(result.items.map(item => item.programId), [2]);
});

test('正常録画は recorded、部分録画は unknown とし、どちらも完了扱いにしない', async () => {
    const recordedRows = [
        { id: 11, programId: 1, isRecording: false, recordingStatus: 'completed' },
        { id: 12, programId: 2, isRecording: false, recordingStatus: 'partial' },
    ];
    const { model } = createModel(recordedRows, []);
    const result = await model.ranking({ startAt: NOW, endAt: NOW + 86_400_000, limit: 20 });
    assert.equal(result.items.find(item => item.program.id === 1).reservation.status, 'recorded');
    assert.equal(result.items.find(item => item.program.id === 2).reservation.status, 'unknown');
});

test('失敗・中止・状態不明の録画を正常録画済みにしない', async () => {
    const recordedRows = [
        { id: 21, programId: 1, isRecording: false, recordingStatus: 'failed' },
        { id: 22, programId: 2, isRecording: false, recordingStatus: null },
    ];
    const { model } = createModel(recordedRows, []);
    const result = await model.ranking({ startAt: NOW, endAt: NOW + 86_400_000, limit: 20 });
    assert.equal(result.items.find(item => item.program.id === 1).reservation.status, 'unknown');
    assert.equal(result.items.find(item => item.program.id === 2).reservation.status, 'unknown');
});

test('未対応の放送種別へBSトル数を誤って割り当てない', async () => {
    const { model } = createModel();
    model['programs'] = { findIds: async () => [program(2, 303, 0x0004)] };
    model['channels'] = { findAll: async () => [{ id: 303, channelType: 'BS4K' }] };
    const result = await model.counts([2]);
    assert.deepEqual(result.items, []);
});

test('手動更新応答は更新受付状態を返す', async () => {
    const { model } = createModel();
    assert.deepEqual(await model.refresh(), { accepted: true, refreshing: false, retryAfterMs: 15 * 60_000 });
});
