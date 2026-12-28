'use strict';

require('reflect-metadata');
const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const { DataSource } = require('typeorm');
const ProgramDB = require('../../dist/model/db/ProgramDB').default;

const setup = async () => {
    const ds = new DataSource({
        type: 'better-sqlite3',
        database: ':memory:',
        entities: [path.resolve(__dirname, '../../dist/db/entities/**/*.js')],
        synchronize: true,
        logging: false,
    });
    await ds.initialize();
    const metadata = ds.getMetadata('Program');
    // NOT NULL の列は型に応じた空の値で埋める
    const base = Object.fromEntries(
        metadata.columns
            .filter(c => !c.isNullable && c.default === undefined && !c.isGenerated)
            .map(c => [c.propertyName, c.type === 'boolean' ? false : c.type === String || c.type === 'text' ? '' : 0]),
    );
    // 番組は検索の「now <= endAt」を通すため、判定時刻 (base) より 7 日先の時刻を基準にする
    const base0 = Date.now() + 7 * 24 * 60 * 60 * 1000;
    const programs = [
        { id: 1, startAt: base0 - 600000, endAt: base0 - 300000 }, // 終了済み (判定時刻より前に終わる)
        { id: 2, startAt: base0 - 100000, endAt: base0 + 100000 }, // 放送中
        { id: 3, startAt: base0, endAt: base0 + 200000 }, // 判定時刻ちょうどに始まる (放送中)
        { id: 4, startAt: base0 + 100000, endAt: base0 + 200000 }, // これから
        { id: 5, startAt: base0 - 200000, endAt: base0 }, // 判定時刻ちょうどに終わる (放送中ではない)
    ];
    for (const p of programs) {
        await ds
            .createQueryBuilder()
            .insert()
            .into('Program')
            .values({ ...base, ...p, channelId: 1, duration: p.endAt - p.startAt, name: `P${p.id}` })
            .updateEntity(false)
            .execute();
    }
    const db = new ProgramDB(
        { getLogger: () => ({}) },
        { getConfig: () => ({}) },
        {
            getConnection: async () => ds,
            getLikeStr: () => 'like',
            isEnableCS: () => true,
            isEnabledRegexp: () => true,
        },
        { run: f => f() },
    );
    return { ds, db, onAirAt: base0 };
};

test('放送中のみの条件は、開始時刻以前かつ終了時刻より前の番組だけを返す', async () => {
    const { ds, db, onAirAt } = await setup();
    try {
        const ids = async option => (await db.findRule({ searchOption: { durationMin: 0 }, ...option })).map(p => p.id);

        // 比較対象: 判定時刻なしでは全件 (開始時刻の昇順)
        assert.deepEqual(await ids({}), [1, 5, 2, 3, 4]);
        // 判定時刻で絞る。開始ちょうどは含み、終了ちょうどは含まない
        assert.deepEqual(await ids({ onAirAt }), [2, 3]);
        // 件数の上限は絞り込み後に効く
        assert.deepEqual(await ids({ onAirAt, limit: 1 }), [2]);
    } finally {
        await ds.destroy();
    }
});
