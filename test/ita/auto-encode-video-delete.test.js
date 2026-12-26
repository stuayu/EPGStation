'use strict';
// 依頼の元ではない動画を消しても、残っている自動エンコード依頼は破棄しない。
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const { randomUUID } = require('node:crypto');
const { DataSource } = require('typeorm');
const Handoff = require('../../dist/model/service/encode/AutoEncodeHandoff');
const E = require('../../dist/db/entities/AutoEncodeOutbox').default;
const M = require('../../dist/db/migrations/sqlite/1797600130000-AutoEncodeOutbox').AutoEncodeOutbox1797600130000;

const open = async t => {
    const db = await new DataSource({ type: 'better-sqlite3', database: ':memory:', entities: [E], migrations: [M] }).initialize();
    t.after(() => db.destroy());
    await db.query('CREATE TABLE recorded(id INTEGER PRIMARY KEY)');
    await db.query('CREATE TABLE video_file(id INTEGER PRIMARY KEY,recordedId INTEGER)');
    await db.runMigrations();
    await db.query('INSERT INTO recorded VALUES(1)');
    await db.query('INSERT INTO video_file VALUES(10,1),(11,1)');
    await db.getRepository(E).insert({ recordedId: 1, delivery: randomUUID(), owner: randomUUID(), ledger: null,
        state: 'pending', digest: 'a'.repeat(64), payload: JSON.stringify({ sourceId: 10 }), acceptedIds: null });
    return db;
};

test('別の動画の削除では依頼が残り、DB も削除を止めない', async t => {
    const db = await open(t);
    assert.equal(await Handoff.autoEncodeHoldsFile(db, 1, 11), false);
    await Handoff.discardAutoEncodeForFile(db, 1, 11);
    await db.query('DELETE FROM video_file WHERE id=11');
    assert.equal((await db.getRepository(E).findOneBy({ recordedId: 1 })).state, 'pending');
    await assert.rejects(db.query('DELETE FROM video_file WHERE id=10'), /AutoEncodeSourceHeld/);
    await assert.rejects(db.query('DELETE FROM recorded WHERE id=1'), /AutoEncodeSourceHeld/);
});

test('依頼の元の動画を利用者が消すときは依頼を破棄する', async t => {
    const db = await open(t);
    assert.equal(await Handoff.autoEncodeHoldsFile(db, 1, 10), true);
    await Handoff.discardAutoEncodeForFile(db, 1, 10);
    await db.query('DELETE FROM video_file WHERE id=10');
});

test('元の動画が無い依頼は、動画の削除で破棄する', async t => {
    const db = await open(t);
    await db.getRepository(E).update({ recordedId: 1 }, { state: 'review', payload: JSON.stringify({ sourceId: 0 }) });
    await Handoff.discardAutoEncodeForFile(db, 1, 11);
    assert.equal((await db.getRepository(E).findOneBy({ recordedId: 1 })).state, 'retired');
});
