'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { DataSource } = require('typeorm');
const SeriesDB = require('../../dist/model/db/SeriesDB').default;
const ProgramDB = require('../../dist/model/db/ProgramDB').default;

const distDir = path.join(__dirname, '..', '..', 'dist');
const logger = { getLogger: () => ({ system: { info() {}, warn() {}, error() {}, debug() {} } }) };

// C5 の新番組検出で使う 2 つの読み取り (番組表の [新] と保存済みの初回放送) を実 SQLite で確かめる
const createDataSource = database =>
    new DataSource({
        type: 'better-sqlite3',
        database,
        entities: [path.join(distDir, 'db', 'entities', '**', '*.js')],
        migrations: [path.join(distDir, 'db', 'migrations', 'sqlite', '*.js')],
        migrationsRun: false,
        synchronize: false,
        logging: false,
    });

async function insertProgram(ds, values) {
    const columns = await ds.query(`PRAGMA table_info("program")`);
    const base = { updateTime: 1, eventId: 1, serviceId: 1, networkId: 1, eitDurationUndefined: 0, isFree: 1 };
    const row = { ...base, ...values };
    const names = [];
    const params = [];
    for (const column of columns) {
        if (Object.prototype.hasOwnProperty.call(row, column.name)) {
            names.push(`"${column.name}"`);
            params.push(row[column.name]);
        } else if (column.notnull === 1 && column.dflt_value === null && column.pk !== 1) {
            names.push(`"${column.name}"`);
            params.push(/int|bigint|real|boolean|numeric/i.test(column.type) ? 0 : '');
        }
    }
    await ds.query(`INSERT INTO "program" (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`, params);
}

test('新番組の読み取り: 番組表は [新] の番組だけを範囲で返し、初回放送は airType と範囲で絞る', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epgstation-new-programs-'));
    const ds = createDataSource(path.join(dir, 'database.db'));
    await ds.initialize();
    try {
        await ds.runMigrations();
        const op = { getConnection: async () => ds };
        const seriesDB = new SeriesDB(op, logger);
        const programDB = new ProgramDB(
            logger,
            { getConfig: () => ({}) },
            op,
            { run: fn => fn() },
        );
        const FROM = 1_000_000;
        const TO = 2_000_000;
        // program の NOT NULL 列は型に応じた仮の値で埋める (names だけ指定する)
        await insertProgram(ds, { id: 1, channelId: 1000, startAt: FROM + 10, endAt: FROM + 20, name: '[新] 作品A' });
        await insertProgram(ds, { id: 2, channelId: 1000, startAt: FROM + 10, endAt: FROM + 20, name: '通常の番組' });
        await insertProgram(ds, { id: 3, channelId: 1000, startAt: TO + 10, endAt: TO + 20, name: '[新] 範囲外' });
        const found = await programDB.findNewMarkedPrograms(FROM, TO);
        assert.deepEqual(found.map(x => Number(x.id)), [1]);

        const series = await seriesDB.createSeries({
            title: '作品B',
            normalizedTitle: '作品b',
            preferredChannelId: 1000,
            createdAt: 1,
            updatedAt: 1,
        });
        const other = await seriesDB.createSeries({
            title: '作品C',
            normalizedTitle: '作品c',
            preferredChannelId: 1000,
            createdAt: 1,
            updatedAt: 1,
        });
        const broadcastDB = new (require('../../dist/model/db/SeriesBroadcastDB').default)(op);
        await broadcastDB.upsertFromSyobocal({ seriesId: series.id, episodeId: null, channelId: 1000, startAt: FROM + 30, endAt: FROM + 60, comment: null, airType: 'first', confidence: 0.9 }, 1);
        await broadcastDB.upsertFromSyobocal({ seriesId: other.id, episodeId: null, channelId: 1000, startAt: FROM + 40, endAt: FROM + 70, comment: null, airType: 'rerun', confidence: 0.9 }, 2);

        const rows = await seriesDB.listFirstBroadcastsInRange(FROM, TO);
        assert.equal(rows.length, 1);
        assert.equal(rows[0].seriesId, series.id);
        assert.equal(rows[0].seriesTitle, '作品B');
        assert.equal(rows[0].startAt, FROM + 30);
    } finally {
        await ds.destroy();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
