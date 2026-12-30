'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const test = require('node:test');

const clientRequire = createRequire(path.resolve(__dirname, '../../client/package.json'));
clientRequire('reflect-metadata');
const ts = clientRequire('typescript');

function loadGuideState() {
    const file = path.resolve(__dirname, '../../client/src/model/state/guide/GuideState.ts');
    const source = fs.readFileSync(file, 'utf8');
    const { outputText } = ts.transpileModule(source, {
        compilerOptions: {
            module: ts.ModuleKind.CommonJS,
            target: ts.ScriptTarget.ES2022,
            experimentalDecorators: true,
        },
    });
    const loaded = { exports: {} };
    const scheduleWaiters = [];
    const reserveWaiters = [];
    const channels = new Map([
        [1, { id: 1, channelType: 'GR', type: 1, name: '古い局' }],
        [2, { id: 2, channelType: 'GR', type: 1, name: '新しい局' }],
    ]);
    const scheduleApi = {
        getSchedules: option => new Promise(resolve => scheduleWaiters.push({ option, resolve })),
        getChannelSchedule: option => new Promise(resolve => scheduleWaiters.push({ option, resolve })),
    };
    const reserveUtil = {
        getReserveIndex: option => new Promise(resolve => reserveWaiters.push({ option, resolve })),
    };
    const dependencies = {
        '@/util/aribGaiji': { appendArib: (element, value) => element.append(value) },
        '@/model/channels/ChannelModel': { __esModule: true, default: { isAudioVideoService: () => true } },
        '@/model/serverConfig/IServerConfigModel': {},
        '@/model/storage/guide/IGuideGenreSettingStorageModel': {},
        '@/util/AffiliationChannelSort': { sortByKeyStationAndPrefecture: schedules => schedules },
        '@/util/FeatureFlags': { isFeatureEnabled: () => false },
        '@/util/OfflineStartup': { isOfflineStartup: () => false },
        '@/util/SeriesTitleNormalizer': { normalizeSeriesTitleForGuide: value => value },
        '@/util/GuideAppendPolicy.mjs': { resolveSingleStationAppend: () => null },
        '@/util/ToruDisplayUtil.mjs': {
            getToruLevelClass: () => '',
            getToruLevelIcon: () => '',
            formatToruCount: () => '',
            getToruLevelLabel: () => '',
            resolveGuideToruMode: () => 'standard',
            shouldOmitToruForCell: () => false,
        },
        '@/util/ToruDisplayTypes': {},
        '@/util/DateUtil': {
            default: { format: () => '26060212', getJaDate: value => value },
        },
        '../../api/toru/ToruTypes': {},
        '../../api/schedule/IScheduleApiModel': {},
        '../../api/series/ISeriesApiModel': {},
        '../../storage/setting/ISettingStorageModel': {},
        './IGuideProgramDialogState': {},
        './IGuideReserveUtil': {},
        './IGuideState': {},
    };
    const requireFrom = id => {
        if (Object.hasOwn(dependencies, id)) return dependencies[id];
        if (id.endsWith('/DateUtil'))
            return { __esModule: true, default: { format: () => '26060212', getJaDate: value => value } };
        return clientRequire(id);
    };
    new Function('require', 'module', 'exports', outputText)(requireFrom, loaded, loaded.exports);
    const GuideState = loaded.exports.default;
    const state = new GuideState(
        scheduleApi,
        { getSavedValue: () => ({ isShowOnlyFreePrograms: false, guideMode: 'all' }) },
        {},
        reserveUtil,
        { getSavedValue: () => ({}) },
        { list: async () => ({ items: [], total: 0 }) },
        { getConfig: () => null },
    );
    return { state, scheduleWaiters, reserveWaiters, channels };
}

const scheduleFor = channel => [
    {
        channel,
        programs: [{ id: channel.id, name: 'test program', startAt: 1000, endAt: 2000 }],
    },
];

test('遅い旧番組表・予約応答は新しい画面範囲を上書きしない', async () => {
    const { state, scheduleWaiters, reserveWaiters, channels } = loadGuideState();
    const oldRequest = state.fetchGuide({ time: '26060210', length: 2, isHalfWidth: false });
    const newRequest = state.fetchGuide({ time: '26060212', length: 2, isHalfWidth: false });
    assert.equal(scheduleWaiters.length, 2);

    scheduleWaiters[1].resolve(scheduleFor(channels.get(2)));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(reserveWaiters.length, 1);
    reserveWaiters[0].resolve({ 2: { id: 22 } });
    await newRequest;

    scheduleWaiters[0].resolve(scheduleFor(channels.get(1)));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(reserveWaiters.length, 1);
    await oldRequest;

    assert.deepEqual(
        state.getChannels().map(channel => channel.name),
        ['新しい局'],
    );
    assert.equal(state.getStartAt(), new Date('2026/06/02 12:00:00 +0900').getTime());
    assert.deepEqual(state.reserveIndex, { 2: { id: 22 } });
});

test('clearDate 中に完了した要求は画面状態を再生成しない', async () => {
    const { state, scheduleWaiters, reserveWaiters, channels } = loadGuideState();
    const request = state.fetchGuide({ time: '26060212', length: 2, isHalfWidth: false });
    scheduleWaiters[0].resolve(scheduleFor(channels.get(2)));
    await new Promise(resolve => setImmediate(resolve));
    state.clearDate();
    reserveWaiters[0].resolve({ 2: { id: 22 } });
    await request;

    assert.deepEqual(state.getChannels(), []);
    assert.equal(state.getStartAt(), 0);
    assert.deepEqual(state.reserveIndex, {});
});

test('旧画面の追加取得と予約応答は新しい画面へ混入しない', async () => {
    const { state, scheduleWaiters, reserveWaiters, channels } = loadGuideState();
    const initial = state.fetchGuide({ time: '26060210', length: 2, isHalfWidth: false });
    scheduleWaiters[0].resolve(scheduleFor(channels.get(1)));
    await new Promise(resolve => setImmediate(resolve));
    reserveWaiters[0].resolve({ 1: { id: 11 } });
    await initial;

    const append = state.appendGuide({ channelId: 1, length: 2, isHalfWidth: false });
    const latest = state.fetchGuide({ time: '26060212', length: 2, isHalfWidth: false });
    scheduleWaiters[2].resolve(scheduleFor(channels.get(2)));
    await new Promise(resolve => setImmediate(resolve));
    reserveWaiters[1].resolve({ 2: { id: 22 } });
    assert.equal(await latest, true);

    scheduleWaiters[1].resolve(scheduleFor(channels.get(1)));
    assert.equal(await append, false);
    assert.deepEqual(
        state.getChannels().map(channel => channel.name),
        ['新しい局'],
    );
    assert.deepEqual(state.reserveIndex, { 2: { id: 22 } });
});

test('旧予約通知の応答は新しい画面の予約表示を上書きしない', async () => {
    const { state, scheduleWaiters, reserveWaiters, channels } = loadGuideState();
    const initial = state.fetchGuide({ time: '26060210', length: 2, isHalfWidth: false });
    scheduleWaiters[0].resolve(scheduleFor(channels.get(1)));
    await new Promise(resolve => setImmediate(resolve));
    reserveWaiters[0].resolve({ 1: { id: 11 } });
    await initial;

    const oldReservationRefresh = state.updateReserves();
    const latest = state.fetchGuide({ time: '26060212', length: 2, isHalfWidth: false });
    scheduleWaiters[1].resolve(scheduleFor(channels.get(2)));
    await new Promise(resolve => setImmediate(resolve));
    reserveWaiters[2].resolve({ 2: { id: 22 } });
    await latest;
    reserveWaiters[1].resolve({ 1: { id: 11 } });
    await oldReservationRefresh;

    assert.deepEqual(
        state.getChannels().map(channel => channel.name),
        ['新しい局'],
    );
    assert.deepEqual(state.reserveIndex, { 2: { id: 22 } });
});
