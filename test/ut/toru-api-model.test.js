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
    schemaVersion: 2, updatedAt: NOW, rangeStart: new Date(NOW).toISOString(), rangeDays: 8, regions: [23, 24],
    regionalRecords: [], statistics: { highlightBases: { 1: 10 }, countsByGroup: { 1: 2 } },
    programCounts: {
        1: { count: 100, stationCount: 2, localCount: 50, localHighlightBase: 25, localRatio: 2, localPopularityLevel: 'normal', highlightBase: 10, ratio: 10, popularityLevel: 'festival', regions: [23, 24], updatedAt: NOW },
        2: { count: 30, stationCount: 1, localCount: 70, localHighlightBase: 10, localRatio: 7, localPopularityLevel: 'so-many', highlightBase: 10, ratio: 3, popularityLevel: 'many', regions: [23], updatedAt: NOW },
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

test('説明の無い同時刻の同名番組は局間で集約しない', async () => {
    const { model } = createModel();
    model['programs'] = {
        findAll: async () => [program(1, 101, 0x7880), program(2, 202, 0x0004)].map(row => ({
            ...row, name: 'ニュース', description: null, extended: null,
            startAt: NOW + 1_000, endAt: NOW + 1_801_000,
        })),
    };
    model['channels'] = { findAll: async () => [{ id: 101, channelType: 'GR' }, { id: 202, channelType: 'BS' }] };
    const result = await model.ranking({ startAt: NOW, endAt: NOW + 86_400_000, groupBroadcasts: true });
    assert.equal(result.total, 2);
    assert.ok(result.items.every(item => item.broadcasts === undefined));
});

test('トル数一覧は地域・放送グループで絞り、0を有効値として返す', async () => {
    const { model } = createModel();
    const result = await model.counts(undefined, 23, 1);
    assert.equal(result.items.length, 1);
    assert.equal(result.items[0].programId, 1);
    assert.equal(result.items[0].count, 100);
    assert.deepEqual([result.items[0].stationCount, result.items[0].localCount], [2, 50]);
    assert.deepEqual(
        [result.items[0].localHighlightBase, result.items[0].localRatio, result.items[0].localPopularityLevel],
        [25, 2, 'normal'],
    );
    assert.equal(result.items[0].stale, false);
    const broadArea = await model.counts([1], 24, 1);
    assert.equal(broadArea.items.length, 1);
    assert.equal(broadArea.items[0].count, 100);
});

test('ランキングの local モードは地域別トル数で並べ替える', async () => {
    const { model } = createModel([] , []);
    const result = await model.ranking({
        startAt: NOW,
        endAt: NOW + 86_400_000,
        sort: 'toruCount',
        toruDisplayMode: 'local',
    });
    assert.deepEqual(result.items.map(item => item.program.id), [2, 1]);
});

test('ランキングは予約情報を一括取得し、人気度順で絞り込み後にページを返す', async () => {
    const { model, reserveCalls } = createModel();
    const result = await model.ranking({ range: 86_400_000, groupId: 1, offset: 0, limit: 20 });
    assert.equal(result.total, 1);
    assert.equal(result.items[0].program.id, 1);
    assert.equal(result.items[0].reservation.status, 'manual');
    assert.deepEqual(reserveCalls, [[1]]);
});


test('同一時刻・番組名・説明の局間放送は最大トル数を代表にし、全局の予約状態を保ってページングする', async () => {
    const { model } = createModel();
    const rows = [
        Object.assign(program(1, 101, 0x7880), {
            name: '同時放送の番組',
            description: '第1話の説明',
            startAt: NOW + 1_000,
            endAt: NOW + 1_801_000,
        }),
        Object.assign(program(2, 202, 0x0004), {
            name: '同時放送の番組',
            description: '第1話の説明',
            startAt: NOW + 1_000,
            endAt: NOW + 1_801_000,
        }),
    ];
    model['programs'] = { findAll: async () => rows };
    model['channels'] = {
        findAll: async () => [{ id: 101, channelType: 'GR' }, { id: 202, channelType: 'BS' }],
    };
    model['schedules'] = {
        getSchedule: async id => {
            const row = rows.find(item => item.id === id);
            return { id, channelId: row.channelId, startAt: row.startAt, endAt: row.endAt, name: row.name };
        },
    };

    const result = await model.ranking({
        startAt: NOW,
        endAt: NOW + 86_400_000,
        groupBroadcasts: true,
        reservation: 'reserved',
        limit: 1,
    });
    assert.equal(result.total, 1);
    assert.equal(result.items.length, 1);
    assert.equal(result.items[0].toru.count, 100);
    assert.deepEqual(
        result.items[0].broadcasts.map(broadcast => [broadcast.program.channelId, broadcast.toru.count, broadcast.reservation.status]),
        [[101, 100, 'manual'], [202, 30, 'unreserved']],
    );
});

test('別話・再放送候補は説明または放送時刻が異なれば集約しない', async () => {
    const { model } = createModel();
    const rows = [
        Object.assign(program(1, 101, 0x7880), { name: '同じ番組名', description: '第1話', startAt: NOW + 1_000, endAt: NOW + 1_801_000 }),
        Object.assign(program(2, 202, 0x0004), { name: '同じ番組名', description: '第2話', startAt: NOW + 1_000, endAt: NOW + 1_801_000 }),
    ];
    model['programs'] = { findAll: async () => rows };
    model['channels'] = { findAll: async () => [{ id: 101, channelType: 'GR' }, { id: 202, channelType: 'BS' }] };
    const result = await model.ranking({ startAt: NOW, endAt: NOW + 86_400_000, groupBroadcasts: true });
    assert.equal(result.total, 2);
    assert.ok(result.items.every(item => item.broadcasts === undefined));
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

/**
 * 期間指定と取得回数を確かめるため、番組を多数持つモデルを作る。
 * schedules.getSchedule の呼び出しを記録し、ページに載る番組だけが詳細取得されることを確認する。
 */
function createLargeRankingModel(count, schedulesCalls) {
    const programs = Array.from({ length: count }, (_value, index) => ({
        id: 5000 + index,
        channelId: 101,
        networkId: 0x7880,
        serviceId: 10 + index,
        eventId: 20 + index,
        startAt: NOW + 60_000 * (index + 1),
        endAt: NOW + 60_000 * (index + 1) + 1_800_000,
        isFree: true,
        genre1: 1,
        genre2: null,
        genre3: null,
    }));
    const programCounts = Object.fromEntries(
        programs.map((row, index) => [
            String(row.id),
            {
                count: index,
                stationCount: 1,
                localCount: index,
                highlightBase: 10,
                ratio: index / 10,
                popularityLevel: 'normal',
                regions: [23],
                updatedAt: NOW,
            },
        ]),
    );
    const toru = { snapshot: () => ({ ...snapshot, programCounts }), restoreCache: () => false };
    const manager = {
        status: () => ({
            enabled: true,
            updatedAt: NOW,
            stale: false,
            expiresAt: NOW + 86_400_000,
            regions: [23],
            refreshing: false,
            lastError: null,
        }),
        refreshManually: async () => true,
    };
    const programDB = { findIds: async () => [], findAll: async () => programs };
    const channelDB = { findAll: async () => [{ id: 101, channelType: 'GR' }] };
    const reserveDB = { findProgramIds: async () => [] };
    const recordedDB = { findProgramIds: async () => [] };
    const schedules = {
        getSchedule: async id => {
            schedulesCalls.push(id);
            const row = programs.find(item => item.id === id);
            return { id, startAt: row.startAt, endAt: row.endAt, channelId: 101 };
        },
    };
    return new ToruApiModel(toru, manager, programDB, channelDB, reserveDB, recordedDB, schedules);
}

test('ランキングは文字列で届いた期間 (startAt / endAt) を数値として扱う', async () => {
    const { model } = createModel();
    // 番組は今から 1 時間以内に放送される。9〜10 日後の期間には含まれないはず
    const later = NOW + 9 * 86_400_000;
    const result = await model.ranking({ startAt: String(later), endAt: String(later + 86_400_000), limit: 20 });
    assert.equal(result.total, 0);
    assert.deepEqual(result.items, []);
});

test('ランキングの期間に数字以外が来たら ToruRankingQueryInvalid で拒否する', async () => {
    const { model } = createModel();
    await assert.rejects(model.ranking({ startAt: 'abc', endAt: String(NOW + 3_600_000) }), {
        message: 'ToruRankingQueryInvalid',
    });
});

test('ランキングは並べ替え・ページングの後に、ページに載る番組だけ詳細を取得する', async () => {
    const schedulesCalls = [];
    const model = createLargeRankingModel(60, schedulesCalls);
    const result = await model.ranking({
        startAt: NOW,
        endAt: NOW + 86_400_000,
        sort: 'toruCount',
        offset: 10,
        limit: 5,
    });
    assert.equal(result.total, 60);
    assert.equal(result.items.length, 5);
    assert.equal(schedulesCalls.length, 5);
    // 件数の降順 (件数 = 番号) なので、先頭 10 件を飛ばした 11 件目からは 49, 48, ...
    assert.deepEqual(
        result.items.map(item => item.toru.count),
        [49, 48, 47, 46, 45],
    );
});

test('同じ条件のランキング要求が重なっても、期間内の全番組の取得は 1 回だけにする', async () => {
    const { model } = createModel();
    let findAllCalls = 0;
    const rows = [program(1, 101, 0x7880), program(2, 202, 0x0004)].map(row => ({ ...row, name: `番組${row.id}`, description: null, extended: null }));
    model['programs'] = { findAll: async () => { findAllCalls++; await new Promise(r => setTimeout(r, 20)); return rows; } };
    const query = { startAt: NOW, endAt: NOW + 86_400_000, groupBroadcasts: true, offset: 0, limit: 20 };
    const results = await Promise.all([model.ranking({ ...query }), model.ranking({ ...query }), model.ranking({ ...query })]);
    assert.equal(findAllCalls, 1);
    assert.deepEqual(results[1], results[0]);
});

test('異なる条件のランキング計算は同時 2 件までに絞り、失敗は次の要求へ持ち越さない', async () => {
    const { model } = createModel();
    let running = 0;
    let maxRunning = 0;
    let fail = true;
    const rows = [program(1, 101, 0x7880), program(2, 202, 0x0004)];
    model['programs'] = {
        findAll: async () => {
            running++;
            maxRunning = Math.max(maxRunning, running);
            await new Promise(r => setTimeout(r, 20));
            running--;
            if (fail) throw new Error('db down');
            return rows;
        },
    };
    const base = { startAt: NOW, endAt: NOW + 86_400_000 };
    const failed = await Promise.allSettled([1, 2, 3, 4].map(limit => model.ranking({ ...base, limit })));
    assert.ok(failed.every(r => r.status === 'rejected'));
    assert.ok(maxRunning <= 2, `同時実行 ${maxRunning}`);
    fail = false;
    const ok = await model.ranking({ ...base, limit: 1 });
    assert.equal(ok.total, 2);
});
