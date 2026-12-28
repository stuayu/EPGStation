'use strict';

require('reflect-metadata');
const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const { DataSource } = require('typeorm');
const RecordedDB = require('../../dist/model/db/RecordedDB').default;

const columns = { isNeedVideoFiles: true, isNeedThumbnails: true, isNeedsDropLog: true, isNeedTags: true };
const JST_DAY = 24 * 60 * 60 * 1000;
// 2026-12-28 (月) 00:00 JST
const MON_JST = Date.UTC(2026, 11, 27, 15);

// EPGSTATION_TEST_PG を指定したときは、同じ内容を PostgreSQL の一時データベースでも確かめる
const pgUrl = process.env.EPGSTATION_TEST_PG;

const setup = async dbType => {
    let ds;
    let close;
    if (dbType === 'postgres') {
        // 本番と同じく DBOperator 経由で接続する (エンティティの型の読み替えと migration が効く)
        const { Client } = require('pg');
        const DBOperator = require('../../dist/model/db/DBOperator').default;
        const database = `epgs_test_filter_${process.pid}`;
        const admin = new Client({ connectionString: pgUrl });
        await admin.connect();
        await admin.query(`CREATE DATABASE ${database}`);
        const url = new URL(pgUrl);
        const config = {
            dbtype: 'postgres',
            postgres: {
                host: url.hostname,
                port: Number(url.port || 5432),
                user: decodeURIComponent(url.username),
                password: decodeURIComponent(url.password),
                database,
            },
        };
        const logger = { getLogger: () => ({ system: { info() {}, warn() {}, error() {}, debug() {}, fatal() {} } }) };
        const operator = new DBOperator(logger, { getConfig: () => config });
        ds = await operator.getConnection();
        close = async () => {
            await operator.closeConnection();
            await admin.query(`DROP DATABASE ${database} WITH (FORCE)`);
            await admin.end();
        };
    } else {
        ds = new DataSource({
            type: 'better-sqlite3',
            database: ':memory:',
            entities: [path.resolve(__dirname, '../../dist/db/entities/**/*.js')],
            synchronize: true,
            logging: false,
        });
        await ds.initialize();
        close = () => ds.destroy();
    }
    const fill = name => {
        const metadata = ds.getMetadata(name);
        return Object.fromEntries(
            metadata.columns
                .filter(c => !c.isNullable && c.default === undefined && !c.isGenerated && !c.isCreateDate && !c.isUpdateDate)
                .map(c => [
                    c.propertyName,
                    c.type === 'boolean' || c.type === Boolean ? false : c.type === String || /text|char/.test(String(c.type)) ? '' : 0,
                ]),
        );
    };
    const insert = (table, values) =>
        ds.createQueryBuilder().insert().into(table).values(values).updateEntity(false).execute();

    // 開始時刻は日本時間で曜日が分かる時刻にする (UTC では前日になる録画を含む)
    const startAts = {
        1: MON_JST + 10 * 3600000, // 月 10:00
        2: MON_JST - 30 * 60000, // 日 23:30
        3: MON_JST - 2 * JST_DAY + 30 * 60000, // 土 00:30 (UTC では金曜)
        4: MON_JST - 3 * JST_DAY + 23 * 3600000, // 金 23:00
        5: MON_JST + 23 * 3600000, // 月 23:00
        6: MON_JST + 1 * JST_DAY + 1 * 3600000, // 火 01:00
    };
    const recordedBase = fill('Recorded');
    for (const [id, startAt] of Object.entries(startAts)) {
        await insert('Recorded', { ...recordedBase, id: Number(id), startAt, endAt: startAt + 3600000, channelId: 1 });
        await insert('VideoFile', {
            recordedId: Number(id),
            type: 'encoded',
            name: 'encoded',
            parentDirectoryName: 'd',
            filePath: `${id}.encoded`,
            size: 1,
        });
    }

    // 録画 1 は視聴完了、録画 5 は途中まで (watching) なので未視聴のまま
    const historyBase = fill('WatchHistory');
    await insert('WatchHistory', { ...historyBase, videoFileId: 1, recordedId: 1, status: 'watched', updatedAt: 1 });
    await insert('WatchHistory', { ...historyBase, videoFileId: 5, recordedId: 5, status: 'watching', updatedAt: 1 });

    const db = new RecordedDB(
        { getConnection: async () => ds, getLikeStr: () => 'like' },
        { run: f => f() },
        { getConfig: () => ({}) },
        {},
        { getLogger: () => ({ system: console }) },
    );
    return { db, destroy: close };
};

const verify = async dbType => {
    const { db, destroy } = await setup(dbType);
    try {
        const list = async option => {
            const [records, total] = await db.findAll({ isHalfWidth: false, ...option }, columns);
            return { ids: records.map(r => r.id), total };
        };

        // 曜日のビット: 日=1, 月=2, 土=64。新しい順
        assert.deepEqual(await list({}), { ids: [6, 5, 1, 2, 3, 4], total: 6 });
        assert.deepEqual(await list({ weekdays: 0x02 }), { ids: [5, 1], total: 2 });
        assert.deepEqual(await list({ weekdays: 0x01 }), { ids: [2], total: 1 });
        // 土曜は UTC では金曜の 15 時台だが、日本時間の土曜として拾う
        assert.deepEqual(await list({ weekdays: 0x40 }), { ids: [3], total: 1 });
        assert.deepEqual(await list({ weekdays: 0x02 | 0x40, limit: 2 }), { ids: [5, 1], total: 3 });
        assert.deepEqual(await list({ weekdays: 0x02 | 0x40, limit: 2, offset: 2 }), { ids: [3], total: 3 });
        assert.deepEqual(await list({ weekdays: 127 }), { ids: [6, 5, 1, 2, 3, 4], total: 6 });

        // 未視聴は視聴完了 (watched) がない録画。途中まで (watching) の録画は含める
        assert.deepEqual(await list({ unwatched: true }), { ids: [6, 5, 2, 3, 4], total: 5 });
        // 未視聴のページングは絞り込み後の件数で切る
        assert.deepEqual(await list({ unwatched: true, limit: 2, offset: 2 }), { ids: [2, 3], total: 5 });
        assert.deepEqual(await list({ unwatched: true, limit: 2, offset: 4 }), { ids: [4], total: 5 });
        // 未視聴と曜日を両方指定した場合は両方を満たす録画だけ
        assert.deepEqual(await list({ unwatched: true, weekdays: 0x02 }), { ids: [5], total: 1 });
        assert.deepEqual(await list({ unwatched: true, weekdays: 0x02, limit: 1 }), { ids: [5], total: 1 });
        // 該当する録画がない曜日 (木) は空と 0 件
        assert.deepEqual(await list({ weekdays: 0x10 }), { ids: [], total: 0 });
    } finally {
        await destroy();
    }
};

const name = '録画一覧は未視聴と曜日 (日本時間) で絞り込み、件数とページを絞り込み後に返す';
test(`SQLite: ${name}`, () => verify('better-sqlite3'));
test(`PostgreSQL: ${name}`, { skip: pgUrl === undefined ? 'EPGSTATION_TEST_PG が未設定' : false }, () => verify('postgres'));
