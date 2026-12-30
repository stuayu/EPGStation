'use strict';
require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const { DataSource } = require('typeorm');
const Program = require('../../dist/db/entities/Program').default;
const Channel = require('../../dist/db/entities/GGuideChannel').default;
const Mapping = require('../../dist/db/entities/GGuideProgram').default;
const ProgramDB = require('../../dist/model/db/ProgramDB').default;
const EPGUpdateManageModel = require('../../dist/model/epgUpdater/EPGUpdateManageModel').default;
const { AddGGuide1798800000000 } = require('../../dist/db/migrations/sqlite/1798800000000-AddGGuide');
const { mergeGuide } = require('../../dist/model/gguide/GGuideMerge');
const { parseChannels, parseListings } = require('../../dist/model/gguide/GGuideParser');

test('SQLite Gガイド migration は既存行を保持し up/down/up、対応表を連動削除する', async t => {
    const db = await new DataSource({ type: 'better-sqlite3', database: ':memory:' }).initialize();
    t.after(() => db.destroy());
    const migration = new AddGGuide1798800000000();
    await db.query('CREATE TABLE program (id bigint PRIMARY KEY NOT NULL)');
    await db.query('INSERT INTO program VALUES (1)');
    await migration.up(db);
    await db.query("INSERT INTO program VALUES (-1, 'gguide')");
    await db.query("INSERT INTO gguide_program VALUES (-1, '1', '2', 3, 4)");
    await db.query('DELETE FROM program WHERE id=-1');
    assert.deepEqual(await db.query('SELECT * FROM gguide_program'), []);
    await db.query("INSERT INTO program VALUES (-1, 'gguide')");
    await migration.down(db);
    assert.deepEqual(await db.query('SELECT * FROM program'), [{ id: 1 }]);
    await migration.up(db);
    assert.deepEqual(await db.query('SELECT * FROM program'), [{ id: 1, source: null }]);
});

test('全件更新を繰り返しても補完番組が残り、後着 EIT の差分・再照合・全件で重複しない', async t => {
    const db = await new DataSource({
        type: 'better-sqlite3',
        database: ':memory:',
        entities: [Program, Channel, Mapping],
        synchronize: true,
    }).initialize();
    t.after(() => db.destroy());
    const logger = { getLogger: () => ({ system: { debug() {}, info() {}, warn() {}, error: console.error } }) };
    const conf = { getConfig: () => ({ gGuide: { enabled: true }, epgRetentionTime: 0 }) };
    const programDB = new ProgramDB(logger, conf, { getConnection: async () => db }, { run: fn => fn() });
    const service = {
        id: 400101,
        networkId: 4,
        serviceId: 101,
        name: '試験局',
        channel: { type: 'BS', channel: 'BS01_0' },
    };
    const channels = parseChannels(require('../fixtures/gguide/channels.json'), 'bsd');
    const [row] = parseListings(require('../fixtures/gguide/listings.json'));
    const startAt = Date.now() + 3600000;
    const snapshot = { channels, listings: [{ ...row, startAt, endAt: startAt + 5400000 }] };
    const eit = {
        networkId: 4,
        serviceId: 101,
        id: 40010100009,
        eventId: 9,
        name: 'EIT',
        startAt,
        duration: 5400000,
        isFree: true,
    };
    // 空の番組取得は既存データを保持して失敗するため、補完番組と重ならない遠い EIT を 1 件置く
    const far = { ...eit, id: 40010100001, eventId: 1, name: 'far', startAt: startAt + 864000000 };
    const count = async () => (await db.manager.count(Program)) - (await db.manager.countBy(Program, { id: far.id }));
    let programs = [far];
    const model = new EPGUpdateManageModel(
        logger,
        conf,
        { getClient: () => ({ getServices: async () => [service], getPrograms: async () => programs }) },
        { insert: async () => {}, deleteInvalidChannels: async () => 0 },
        programDB,
        undefined,
        { snapshot: async () => snapshot },
    );
    await model.updateAll();
    const saved = await db.manager.findOneByOrFail(Program, { source: 'gguide' });
    assert.equal(saved.genre1, 1);
    assert.equal(saved.description, row.shortDesc);
    assert.equal(await db.manager.count(Channel), 2);
    await model.updateAll();
    assert.equal((await db.manager.findOneByOrFail(Mapping, { programId: saved.id })).eid, row.eid);
    assert.equal(await count(), 1);
    const index = { 4: { 101: { id: service.id, ...service.channel } } };
    // 既に終了扱いで保持中の枠を、延長された補完番組で置換する。
    await db.manager.update(Program, saved.id, { endAt: Date.now() - 1000 });
    await programDB.insert(
        index,
        [],
        [],
        { now: Date.now(), retentionThreshold: null },
        mergeGuide(index, snapshot, new Set(), Date.now()),
    );
    assert.equal((await db.manager.findOneByOrFail(Program, { id: saved.id })).endAt, snapshot.listings[0].endAt);
    await programDB.update(index, { insert: [eit], update: [], delete: [] });
    assert.equal(await db.manager.count(Mapping), 0);
    assert.equal(await count(), 1);
    await programDB.replaceGuide(index, mergeGuide(index, snapshot, new Set(), Date.now()));
    assert.equal(await count(), 1);
    programs = [far, eit];
    await model.updateAll();
    assert.deepEqual(
        (await db.manager.find(Program)).filter(p => p.id !== far.id).map(p => [p.name, p.source]),
        [['EIT', null]],
    );
    assert.equal(await db.manager.count(Mapping), 0);

    // 補完番組の直後に始まる EIT は重ならないため両方残る。
    programs = [far, { ...eit, startAt: startAt + 5400000 }];
    await model.updateAll();
    assert.equal(await count(), 2);
    await programDB.applyEitProgram(service.id, {
        eventId: 9,
        receivedAt: Date.now(),
        startAt,
        durationSec: 5400,
        isFollowing: false,
    });
    assert.equal(await db.manager.count(Mapping), 0);
    await model.updateAll();
    assert.equal(await count(), 1);
    assert.equal((await db.manager.findOneByOrFail(Program, { id: eit.id })).startAt, startAt);
});

async function setupProgramDB(t) {
    const db = await new DataSource({
        type: 'better-sqlite3',
        database: ':memory:',
        entities: [Program, Channel, Mapping],
        synchronize: true,
    }).initialize();
    t.after(() => db.destroy());
    const warnings = [];
    const logger = {
        getLogger: () => ({ system: { debug() {}, info() {}, warn: v => warnings.push(v), error: console.error } }),
    };
    const conf = { getConfig: () => ({ gGuide: { enabled: true }, epgRetentionTime: 0 }) };
    const programDB = new ProgramDB(logger, conf, { getConnection: async () => db }, { run: fn => fn() });
    const index = { 4: { 101: { id: 400101, type: 'BS', channel: 'BS01_0' } } };
    const channels = parseChannels(require('../fixtures/gguide/channels.json'), 'bsd');
    const [row] = parseListings(require('../fixtures/gguide/listings.json'));
    const base = Date.now() + 3600000;
    const minutes = n => n * 60000;
    const guide = (from, to) => ({ ...row, startAt: base + minutes(from), endAt: base + minutes(to) });
    const batch = (...listings) => mergeGuide(index, { channels, listings }, new Set(), Date.now());
    const eit = (eventId, from, to) => ({
        networkId: 4,
        serviceId: 101,
        id: 40010100000 + eventId,
        eventId,
        name: 'EIT' + eventId,
        startAt: base + minutes(from),
        duration: minutes(to - from),
        isFree: true,
    });
    const rows = async () =>
        (await db.manager.find(Program, { order: { startAt: 'ASC' } })).map(p => [
            p.source ?? 'eit',
            (p.startAt - base) / 60000,
        ]);
    return { db, programDB, index, base, minutes, guide, batch, eit, rows, warnings };
}

test('開始時刻がずれて EIT と重なる補完番組は、全件・定期・差分・EIT 延長のどの経路でも残さない', async t => {
    const { db, programDB, index, base, minutes, guide, batch, eit, rows } = await setupProgramDB(t);
    const keep = () => ({ now: Date.now(), retentionThreshold: null });
    const listings = batch(guide(-10, 30), guide(60, 90), guide(95, 120));

    await programDB.insert(index, [eit(1, 0, 60)], [], keep(), listings);
    assert.deepEqual(await rows(), [
        ['eit', 0],
        ['gguide', 60],
        ['gguide', 95],
    ]);
    await programDB.replaceGuide(index, listings);
    assert.equal((await rows()).length, 3);
    await programDB.update(index, { insert: [eit(2, 100, 110)], update: [], delete: [] });
    assert.deepEqual(await rows(), [
        ['eit', 0],
        ['gguide', 60],
        ['eit', 100],
    ]);
    // 開始時刻は同じまま、延長だけで補完番組に重なる。
    await programDB.applyEitProgram(400101, {
        eventId: 1,
        receivedAt: Date.now(),
        startAt: base,
        durationSec: minutes(70) / 1000,
        isFollowing: false,
    });
    assert.deepEqual(await rows(), [
        ['eit', 0],
        ['eit', 100],
    ]);
    assert.equal(await db.manager.count(Mapping), 0);
});

test('補完番組の保存に失敗しても EIT の全件更新は確定する', async t => {
    const { programDB, index, guide, batch, eit, rows, warnings } = await setupProgramDB(t);
    const broken = batch(guide(60, 90));
    broken.channels = [broken.channels[0], broken.channels[0]];
    await programDB.insert(index, [eit(1, 0, 60)], [], { now: Date.now(), retentionThreshold: null }, broken);
    assert.deepEqual(await rows(), [['eit', 0]]);
    assert.equal(warnings.length, 1);
});

test('デッドロックで全体が巻き戻ったときは全件更新を成功扱いにしない', async t => {
    const { programDB, index, guide, batch, eit, rows } = await setupProgramDB(t);
    programDB.log = { system: { error() {}, warn() {} } };
    programDB.insertGuide = async () => {
        throw Object.assign(new Error('deadlock'), { code: 'ER_LOCK_DEADLOCK' });
    };
    await assert.rejects(
        programDB.insert(index, [eit(1, 0, 60)], [], { now: Date.now(), retentionThreshold: null }, batch(guide(60, 90))),
        /InsertError/,
    );
    assert.deepEqual(await rows(), []);
});

test('放送時間未定の EIT は開始直後だけを占有し、暫定3時間に重なる補完番組を残す', async t => {
    const { programDB, index, base, minutes, guide, batch, eit, rows } = await setupProgramDB(t);
    const keep = () => ({ now: Date.now(), retentionThreshold: null });
    const undefinedEit = { ...eit(1, 0, 60), duration: 1 };
    const listings = batch(guide(0, 30), guide(4, 40), guide(45, 90));
    const expected = [
        ['eit', 0],
        ['gguide', 45],
    ];

    await programDB.insert(index, [undefinedEit], [], keep(), listings);
    assert.deepEqual(await rows(), expected);
    await programDB.replaceGuide(index, listings);
    assert.deepEqual(await rows(), expected);
    await programDB.update(index, { insert: [], update: [undefinedEit], delete: [] });
    assert.deepEqual(await rows(), expected);
    await programDB.applyEitProgram(400101, {
        eventId: 1,
        receivedAt: Date.now(),
        startAt: base + minutes(1),
        durationSec: null,
        isFollowing: false,
    });
    assert.deepEqual(await rows(), [
        ['eit', 1],
        ['gguide', 45],
    ]);
    // 時刻から引く場合も、番組表と同じく後から始まる補完番組を返す。
    assert.equal((await programDB.findChannelIdAndTime(400101, base + minutes(50))).source, 'gguide');
    assert.equal((await programDB.findChannelIdAndTime(400101, base + minutes(20))).source, null);
});
