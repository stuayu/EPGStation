'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const { DataSource } = require('typeorm');
const Recorded = require('../../dist/db/entities/Recorded').default;
const WatchHistory = require('../../dist/db/entities/WatchHistory').default;
const WatchHistoryDB = require('../../dist/model/db/WatchHistoryDB').default;

// 実際の TypeORM + better-sqlite3 で、視聴完了回数の加算 (upsert 内) と録画単位の集計を確かめる
test('視聴完了回数は完了へ遷移したときだけ増え、録画単位で集計できる', async () => {
    const ds = new DataSource({
        type: 'better-sqlite3',
        database: ':memory:',
        entities: [path.resolve(__dirname, '../../dist/db/entities/**/*.js')],
        synchronize: true,
        logging: false,
    });
    await ds.initialize();
    try {
        const fill = name =>
            Object.fromEntries(
                ds
                    .getMetadata(name)
                    .columns.filter(c => !c.isNullable && c.default === undefined && !c.isGenerated && !c.isCreateDate && !c.isUpdateDate)
                    .map(c => [c.propertyName, c.type === 'boolean' || c.type === Boolean ? false : c.type === String || /text|char/.test(String(c.type)) ? '' : 0]),
            );
        const insertRecorded = (id, isRecording) =>
            ds.createQueryBuilder().insert().into(Recorded).values({ ...fill('Recorded'), id, isRecording }).updateEntity(false).execute();
        await insertRecorded(1, false);
        await insertRecorded(2, true); // 録画中は集計から除く
        await insertRecorded(3, false); // 視聴していない録画は含めない

        const db = new WatchHistoryDB({ getConnection: async () => ds });
        const put = (videoFileId, recordedId, position, status, updatedAt) =>
            db.upsert({ videoFileId, recordedId, position, duration: 100, status, updatedAt });
        const count = async videoFileId => (await db.findByVideoFileId(videoFileId)).viewCount;

        await put(10, 1, 50, 'watching', 1);
        assert.equal(await count(10), 0);
        await put(10, 1, 95, 'watched', 2);
        assert.equal(await count(10), 1);
        // 完了済みの行を再度保存しても数えない (位置の定期保存)
        await put(10, 1, 100, 'watched', 3);
        assert.equal(await count(10), 1);
        // 見直して再び完了したら、もう 1 回と数える
        await put(10, 1, 10, 'watching', 4);
        await put(10, 1, 100, 'watched', 5);
        assert.equal(await count(10), 2);

        // 同じ録画の別ファイルも合算する
        await put(11, 1, 100, 'watched', 6);
        // 録画中の録画は集計から除く
        await put(20, 2, 100, 'watched', 7);
        // 回数 0 の録画は集計に含めない
        await put(30, 3, 50, 'watching', 8);

        const rows = await db.findViewCountsByRecorded();
        assert.deepEqual(rows, [{ recordedId: 1, viewCount: 3, lastViewedAt: 6 }]);
        assert.equal(await ds.getRepository(WatchHistory).count(), 4);
    } finally {
        await ds.destroy();
    }
});
