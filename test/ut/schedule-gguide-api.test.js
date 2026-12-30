'use strict';

require('reflect-metadata');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const yaml = require('js-yaml');
const ScheduleApiModel = require('../../dist/model/api/schedule/ScheduleApiModel').default;

const makeProgram = source => ({
    id: 123,
    channelId: 9,
    startAt: 1000,
    endAt: 2000,
    duration: 1000,
    isFree: true,
    name: 'テスト番組',
    halfWidthName: 'テスト番組',
    source,
    description: null,
    extended: null,
    rawExtended: null,
    genre1: null,
    subGenre1: null,
    genre2: null,
    subGenre2: null,
    genre3: null,
    subGenre3: null,
    videoType: null,
    videoResolution: null,
    videoStreamContent: null,
    videoComponentType: null,
    audioSamplingRate: null,
    audioComponentType: null,
    audios: null,
});

const makeModel = (program, detail) => {
    const calls = [];
    const model = new ScheduleApiModel(
        {},
        { findId: async () => program, findRule: async () => [program] },
        {},
        {},
        { getConfig: () => ({}) },
        undefined,
        undefined,
        {
            detail: async value => {
                calls.push(value.id);
                return detail;
            },
        },
    );
    return { model, calls };
};

test('Gガイド由来番組の詳細だけ補完情報を取得する', async () => {
    const detail = { gcn: 'otd-1', eid: 'event-2', longDesc: '長い説明', talents: ['出演者'] };
    const { model, calls } = makeModel(makeProgram('gguide'), detail);

    const result = await model.getSchedule(123, false);

    assert.equal(result.source, 'gguide');
    assert.deepEqual(result.gGuide, detail);
    assert.deepEqual(calls, [123]);
});

test('番組一覧ではGガイド補完を呼ばず、出典だけ返す', async () => {
    const { model, calls } = makeModel(makeProgram('gguide'), undefined);

    const result = await model.search({}, false);

    assert.equal(result[0].source, 'gguide');
    assert.equal(result[0].gGuide, undefined);
    assert.deepEqual(calls, []);
});

test('通常番組の詳細ではGガイド補完を呼ばない', async () => {
    const { model, calls } = makeModel(makeProgram(null), undefined);

    const result = await model.getSchedule(123, false);

    assert.equal(result.source, null);
    assert.equal(result.gGuide, undefined);
    assert.deepEqual(calls, []);
});

test('Gガイド状態APIをOpenAPIに定義する', () => {
    const api = yaml.load(fs.readFileSync(path.join(__dirname, '../../api.yml'), 'utf8'));

    assert.ok(api.paths['/schedules/gguide/status'].get);
    assert.equal(
        api.paths['/schedules/gguide/status'].get.responses['200'].content['application/json'].schema.$ref,
        '#/components/schemas/GGuideStatus',
    );
});

test('状態ルートは無効時に外部通信やDB接続を行わず件数0を返す', async t => {
    const container = require('../../dist/model/ModelContainer').default;
    const GGuideModel = require('../../dist/model/gguide/GGuideModel').default;
    const { get } = require('../../dist/model/service/api/schedules/gguide/status');
    const model = new GGuideModel({ getConfig: () => ({}) }, {}, {});
    container.bind('IGGuideModel').toConstantValue(model);
    t.after(() => container.unbind('IGGuideModel'));
    let body, code;
    const res = {
        status(value) {
            code = value;
            return this;
        },
        json(value) {
            body = value;
            return this;
        },
        header() {},
    };
    await get({}, res);
    assert.equal(code, 200);
    assert.deepEqual(body, { enabled: false, channelCount: 0, programCount: 0 });
});

test('放送時間未定の EIT の終了時刻は、番組表と XMLTV で補完番組の開始までにする', async () => {
    const eit = { ...makeProgram(null), id: 1, startAt: 1000, endAt: 10801000, duration: 1, channelType: 'BS' };
    const guide = { ...makeProgram('gguide'), id: -1, startAt: 3601000, endAt: 5401000, duration: 1800000 };
    const channel = { id: 9, channelType: 'BS', channel: 'BS01_0', serviceId: 101, networkId: 4, name: '局' };
    const programDB = { findSchedule: async () => [eit, guide] };

    const { model } = makeModel(eit, undefined);
    model.programDB = programDB;
    model.channelDB = { findId: async () => channel };
    model.broadcastAffiliation = { updateCache: async () => {} };
    model.toScheduleChannleItem = () => ({ id: 9 });
    const [schedule] = await model.getChannelSchedule({ channelId: 9, startAt: 1000, days: 1, isHalfWidth: false });
    assert.equal(schedule.programs[0].endAt, guide.startAt);

    const IPTV = require('../../dist/model/api/iptv/IPTVApiModel').default;
    const iptv = Object.create(IPTV.prototype);
    iptv.programDB = programDB;
    iptv.channelDB = { findAll: async () => [channel] };
    const xml = await iptv.getEpg(1, false);
    const stop = iptv.getTimeStr(guide.startAt);
    assert.ok(xml.includes(`stop="${stop}"`));
    assert.ok(!xml.includes(`stop="${iptv.getTimeStr(eit.endAt)}"`));
});

test('EIT が放送中と示す間は、開始時刻を過ぎた補完番組を次番組にしない', async () => {
    const now = Date.now();
    const channel = { id: 9, networkId: 4, serviceId: 101, channelType: 'BS' };
    const eventId = 5;
    const id = (4 * 100000 + 101) * 100000 + eventId;
    const eit = { ...makeProgram(null), id, startAt: now - 3600000, endAt: now + 7200000, duration: 1 };
    const row = { ...makeProgram('gguide'), duration: 1800000 };
    const started = { ...row, id: -1, startAt: now - 60000, endAt: now + 1740000 };
    const later = { ...row, id: -2, startAt: now + 1740000, endAt: now + 3540000 };
    const model = new ScheduleApiModel(
        { findAll: async () => [channel] },
        { findBroadcasting: async () => [eit, started, later] },
        {},
        {},
        { getConfig: () => ({}) },
    );
    model.channelDB = { findAll: async () => [channel] };
    model.programDB = { findBroadcasting: async () => [eit, started, later], findId: async () => null };
    model.broadcastAffiliation = { updateCache: async () => {} };
    model.createSchedule = () => [
        {
            channel: { id: 9 },
            programs: [eit, started, later].map(p => model.toScheduleProgramItem(p, false, true)),
        },
    ];
    model.eitPresentStore = {
        get: () => ({ eventId, startAt: eit.startAt, durationSec: null, receivedAt: now, isFollowing: false }),
        getFollowing: () => null,
    };
    const [schedule] = await model.getBroadcastingSchedule({ isHalfWidth: false, includeNextProgram: true });
    assert.deepEqual(
        schedule.programs.map(p => p.id),
        [id, -2],
    );
});
