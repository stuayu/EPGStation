'use strict';

require('reflect-metadata');
const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const { DataSource } = require('typeorm');
const RecordedDB = require('../../dist/model/db/RecordedDB').default;

const columns = { isNeedVideoFiles: true, isNeedThumbnails: true, isNeedsDropLog: true, isNeedTags: true };

const setup = async () => {
    const ds = new DataSource({
        type: 'better-sqlite3',
        database: ':memory:',
        entities: [path.resolve(__dirname, '../../dist/db/entities/**/*.js')],
        synchronize: true,
        logging: false,
    });
    await ds.initialize();
    const insert = (table, values) =>
        ds.createQueryBuilder().insert().into(table).values(values).updateEntity(false).execute();
    const metadata = ds.getMetadata('Recorded');
    // NOT NULL の列は型に応じた空の値で埋める
    const base = Object.fromEntries(
        metadata.columns
            .filter(c => !c.isNullable && c.default === undefined && !c.isGenerated)
            .map(c => [c.propertyName, c.type === 'boolean' ? false : c.type === String || c.type === 'text' ? '' : 0]),
    );
    // 録画 i は開始時刻 i。奇数の録画はエンコード済みファイルだけ、偶数は TS とエンコード済みの両方を持つ
    for (let id = 1; id <= 6; id++) {
        await insert('Recorded', { ...base, id, startAt: id, endAt: id + 1, channelId: id <= 3 ? 1 : 2 });
        const types = id % 2 === 0 ? ['ts', 'encoded'] : ['encoded'];
        for (const type of types) {
            await insert('VideoFile', {
                recordedId: id,
                type,
                name: type,
                parentDirectoryName: 'd',
                filePath: `${id}.${type}`,
                size: 1,
            });
        }
    }
    const db = new RecordedDB(
        { getConnection: async () => ds, getLikeStr: () => 'like' },
        { run: f => f() },
        { getConfig: () => ({}) },
        {},
        { getLogger: () => ({ system: console }) },
    );
    return { ds, db };
};

test('録画一覧は DB で切り出したページと総件数を返し、関連ファイルを欠かさない', async () => {
    const { ds, db } = await setup();
    try {
        const list = async option => {
            const [records, total] = await db.findAll({ isHalfWidth: false, ...option }, columns);
            return { ids: records.map(r => r.id), files: records.map(r => r.videoFiles.length), total };
        };

        assert.deepEqual(await list({ offset: 0, limit: 2 }), { ids: [6, 5], files: [2, 1], total: 6 });
        assert.deepEqual(await list({ offset: 4, limit: 2 }), { ids: [2, 1], files: [2, 1], total: 6 });
        assert.deepEqual(await list({ limit: 2, isReverse: true }), { ids: [1, 2], files: [1, 2], total: 6 });
        assert.deepEqual(await list({ offset: 5 }), { ids: [1], files: [1], total: 6 });
        assert.deepEqual(await list({ channelId: 1, limit: 2 }), { ids: [3, 2], files: [1, 2], total: 3 });
        // 元ファイルで絞っても、返す録画にはエンコード済みファイルも含める
        assert.deepEqual(await list({ hasOriginalFile: true, limit: 2 }), { ids: [6, 4], files: [2, 2], total: 3 });
        assert.deepEqual(await list({ channelId: 9, limit: 2 }), { ids: [], files: [], total: 0 });
        assert.deepEqual(await list({ keyword: 'zzz', limit: 2 }), { ids: [], files: [], total: 0 });
        // 開始時刻が同じ録画は id 順になり、ページをまたいで重複や欠落が出ない
        await ds.query('update recorded set startAt = 1');
        const pages = [];
        for (let offset = 0; offset < 6; offset += 2) pages.push(...(await list({ offset, limit: 2 })).ids);
        assert.deepEqual(pages, [6, 5, 4, 3, 2, 1]);
    } finally {
        await ds.destroy();
    }
});
