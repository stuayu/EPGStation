'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { DataSource } = require('typeorm');
const ProgramDB = require('../../dist/model/db/ProgramDB').default;
const ProgramAlternativesApiModel = require('../../dist/model/api/schedule/ProgramAlternativesApiModel').default;

const distDir = path.join(__dirname, '..', '..', 'dist');
const logger = { getLogger: () => ({ system: { error() {}, info() {}, warn() {} }, debug() {} }) };
const config = { getConfig: () => ({}) };
const START = 1_700_000_000_000;
const END = START + 1_800_000;

function program(id, channelId, overrides = {}) {
    return {
        id,
        updateTime: 1,
        channelId,
        eventId: id,
        serviceId: channelId,
        networkId: 1,
        startAt: START,
        endAt: END,
        startHour: 0,
        week: 0,
        duration: 1_800_000,
        isFree: true,
        name: '同じ番組',
        halfWidthName: '同じ番組',
        shortName: '同じ番組',
        description: '第1話の説明',
        halfWidthDescription: '第1話の説明',
        extended: null,
        halfWidthExtended: null,
        rawExtended: null,
        rawHalfWidthExtended: null,
        genre1: 7,
        channelType: 'GR',
        channel: `ch${channelId}`,
        ...overrides,
    };
}

test('同時放送の候補は実 SQLite で同じ時刻の番組だけを判定して返す', async () => {
    const executedQueries = [];
    const source = new DataSource({
        type: 'better-sqlite3',
        database: ':memory:',
        synchronize: true,
        entities: [path.join(distDir, 'db', 'entities', '**', '*.js')],
        logging: ['query'],
        logger: {
            logQuery: query => executedQueries.push(query),
            logQueryError() {},
            logQuerySlow() {},
            logSchemaBuild() {},
            logMigration() {},
            log() {},
        },
    });
    await source.initialize();
    try {
        const repository = source.getRepository('Program');
        await repository.save([
            program(1, 101),
            program(2, 202),
            // 同じ内容だが時刻が 1 分ずれた別放送 (候補にしない)
            program(3, 303, { startAt: START + 60_000, endAt: END + 60_000 }),
            // 同じ時刻・同じ名前だが説明が違う (候補にしない)
            program(4, 404, { description: '第2話の説明', halfWidthDescription: '第2話の説明' }),
            // 同じ時刻・同じ内容だが説明が空 (集約しない)
            program(5, 505, { description: null, halfWidthDescription: null }),
            program(6, 606, { description: null, halfWidthDescription: null }),
        ]);

        const reserveRows = [{ id: 8, programId: 2, ruleId: null, isConflict: false, isSkip: false, isOverlap: false }];
        const programDB = new ProgramDB(logger, config, { getConnection: async () => source }, { run: fn => fn() });
        const model = new ProgramAlternativesApiModel(
            programDB,
            { findProgramIds: async ids => reserveRows.filter(row => ids.includes(row.programId)) },
            { findProgramIds: async () => [] },
            { getSchedule: async id => ({ id, channelId: id * 100 }) },
            // 局の情報が無い構成では遅れネットの候補は出ない
            { findId: async () => null, findAll: async () => [] },
            { getAffiliation: () => null },
            { get: async () => null },
        );

        const result = await model.get(1, false);
        assert.deepEqual(
            result.items.map(item => [item.channelId, item.program.id, item.reservation.status]),
            [
                [101, 1, 'unreserved'],
                [202, 2, 'manual'],
            ],
        );
        assert.deepEqual(result.items[1].reservation.reserveIds, [8]);

        // 説明が空の番組は、同じ内容でも候補にならない
        assert.deepEqual(await model.get(5, false), { items: [] });
        // 時刻がずれた番組は、説明が同じでも候補にならない
        assert.deepEqual((await model.get(3, false)).items, []);
        // 番組表に無い番組は空
        assert.deepEqual(await model.get(999, false), { items: [] });

        // 時刻の絞り込みは開始・終了時刻の条件つきの SQL で行う (番組の全件は読まない)
        const sameTimeQuery = executedQueries.find(
            query => /"Program"."startAt" = \d+/.test(query) && /"Program"."endAt" = \d+/.test(query),
        );
        assert.ok(sameTimeQuery, '開始・終了時刻で絞る SQL が発行される');
    } finally {
        await source.destroy();
    }
});

test('番組名の一部と局と期間で DB 側を絞る', async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epgs-title-keyword-'));
    const source = new DataSource({
        type: 'better-sqlite3',
        database: path.join(dir, 'database.db'),
        entities: [require('../../dist/db/entities/Program').default],
        synchronize: true,
    });
    await source.initialize();
    t.after(async () => {
        await source.destroy();
        fs.rmSync(dir, { recursive: true, force: true });
    });
    const ProgramDB = require('../../dist/model/db/ProgramDB').default;
    const db = Object.create(ProgramDB.prototype);
    db.op = { getConnection: async () => source };
    db.promieRetry = { run: f => f() };
    const columns = source.getMetadata(require('../../dist/db/entities/Program').default).columns;
    const row = (id, channelId, startAt, halfWidthName) => {
        const value = {};
        for (const column of columns) {
            if (!column.isNullable) value[column.propertyName] = column.type === Number || /int/.test(String(column.type)) ? 0 : column.type === 'boolean' ? false : '';
        }
        return { ...value, id, channelId, startAt, endAt: startAt + 1, name: halfWidthName, halfWidthName };
    };
    await source
        .getRepository(require('../../dist/db/entities/Program').default)
        .insert([row(1, 10, 100, 'ABCの旅 #1'), row(2, 11, 100, 'ABCの旅 #1'), row(3, 10, 900, 'ABCの旅 #2'), row(4, 10, 100, '100%の話')]);
    assert.deepEqual((await db.findByTitleKeyword([10], 0, 500, 'abcの旅')).map(x => x.id), [1]);
    assert.deepEqual((await db.findByTitleKeyword([10, 11], 0, 500, '100%')).map(x => x.id), [4]);
    assert.deepEqual(await db.findByTitleKeyword([10], 0, 500, ''), []);
});
