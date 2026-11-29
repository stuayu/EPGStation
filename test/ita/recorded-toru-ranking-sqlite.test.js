'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const { DataSource } = require('typeorm');
const RecordedDB = require('../../dist/model/db/RecordedDB').default;

const distDir = path.join(__dirname, '..', '..', 'dist');
const logger = { getLogger: () => ({ system: { error() {} } }) };

test('録画一覧は実 SQLite で関連付きトル数順ページを安定して取得する', async () => {
    const executedQueries = [];
    const ormLogger = {
        logQuery: (query, parameters) => executedQueries.push({ query, parameters }),
        logQueryError() {},
        logQuerySlow() {},
        logSchemaBuild() {},
        logMigration() {},
        log() {},
    };
    const source = new DataSource({
        type: 'better-sqlite3',
        database: ':memory:',
        synchronize: true,
        entities: [path.join(distDir, 'db', 'entities', '**', '*.js')],
        logging: ['query'],
        logger: ormLogger,
    });
    await source.initialize();
    try {
        const recordedRepository = source.getRepository('Recorded');
        const videoRepository = source.getRepository('VideoFile');
        const fixtures = [
            { id: 1, toruCount: null, startAt: 9_000 },
            { id: 2, toruCount: 0, startAt: 10_000 },
            { id: 3, toruCount: 7, startAt: 10_000 },
            { id: 4, toruCount: 7, startAt: 10_000 },
            { id: 5, toruCount: 2, startAt: 11_000 },
            { id: 6, toruCount: null, startAt: 12_000 },
        ];
        for (const fixture of fixtures) {
            await recordedRepository.save({
                ...fixture,
                reserveId: null,
                ruleId: null,
                programId: fixture.id,
                toruHighlightBase: null,
                toruCapturedAt: fixture.toruCount === null ? null : 100,
                channelId: 1,
                isProtected: false,
                endAt: fixture.startAt + 1_000,
                duration: 1_000,
                name: `recorded-${fixture.id}`,
                halfWidthName: `recorded-${fixture.id}`,
                isRecording: false,
                recordingStatus: 'completed',
                endReason: null,
                dropLogFileId: null,
            });
        }
        // JOIN 行が重複する録画を作り、TypeORM の skip/take distinct query 経路を通す。
        await videoRepository.save([
            { parentDirectoryName: 'dir', filePath: '1.ts', type: 'ts', name: '1.ts', recordedId: 4 },
            { parentDirectoryName: 'dir', filePath: '1-alt.ts', type: 'ts', name: '1-alt.ts', recordedId: 4 },
            { parentDirectoryName: 'dir', filePath: '2.ts', type: 'ts', name: '2.ts', recordedId: 3 },
        ]);

        const db = new RecordedDB({ getConnection: async () => source }, { run: fn => fn() }, {}, {}, logger);
        const columns = { isNeedVideoFiles: true, isNeedThumbnails: false, isNeedsDropLog: false, isNeedTags: false };
        const getPage = offset =>
            db.findAll({ isHalfWidth: false, sortBy: 'toruCount', offset, limit: 2 }, columns);

        const [firstPage, firstTotal] = await getPage(0);
        const [secondPage, secondTotal] = await getPage(2);
        const [thirdPage, thirdTotal] = await getPage(4);

        assert.deepEqual(firstPage.map(row => row.id), [4, 3]);
        assert.deepEqual(secondPage.map(row => row.id), [5, 2]);
        assert.deepEqual(thirdPage.map(row => row.id), [6, 1]);
        assert.equal(firstTotal, 6);
        assert.equal(secondTotal, 6);
        assert.equal(thirdTotal, 6);
        assert.equal(firstPage[0].videoFiles.length, 2);

        const paginatedQuery = executedQueries.find(({ query }) => query.includes('toruCountIsNull') && /LIMIT/i.test(query));
        assert.ok(paginatedQuery, '計算列 alias を使ったページ取得 SQL が発行される');
        const plan = await source.query(`EXPLAIN QUERY PLAN ${paginatedQuery.query}`, paginatedQuery.parameters);
        assert.ok(Array.isArray(plan));
    } finally {
        await source.destroy();
    }
});
