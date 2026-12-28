'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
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
