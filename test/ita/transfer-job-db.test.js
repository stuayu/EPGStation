'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const { DataSource } = require('typeorm');
const MediaTransferJob = require('../../dist/db/entities/MediaTransferJob').default;
const MediaTransferEvent = require('../../dist/db/entities/MediaTransferEvent').default;
const TransferJobDB = require('../../dist/model/db/TransferJobDB').default;
const { AddMediaTransfer1794500000000 } = require('../../dist/db/migrations/sqlite/1794500000000-AddMediaTransfer');
const { AddMediaTransfer1794500020000 } = require('../../dist/db/migrations/mysql/1794500020000-AddMediaTransfer');
const { TransferError } = require('../../dist/model/transfer/TransferTypes');

const jobRow = (over = {}) => Object.assign(new MediaTransferJob(), {
    deviceId: 1, objectId: 'obj-1', resourceIndex: null, title: '番組', mode: 'move', state: 'QUEUED',
    totalBytes: null, transferredBytes: 0, outputPath: null, sha256: null, sidecarTransferId: null,
    finalizeSent: false, protectionBefore: null, protectionAfter: null, meta: null, error: null,
    recordedId: null, attempts: 1, createdAt: 1, updatedAt: 1, startedAt: null, finishedAt: null,
}, over);

test('MySQL の転送マイグレーションは 2 テーブルと外部キーを作り、down で逆順に消す', async () => {
    const statements = [];
    const runner = { query: async sql => statements.push(sql) };
    const migration = new AddMediaTransfer1794500020000();
    await migration.up(runner);
    assert.equal(statements.length, 3);
    assert.match(statements[0], /CREATE TABLE `media_transfer_job`/);
    assert.match(statements[1], /CREATE TABLE `media_transfer_event`/);
    assert.match(statements[2], /FOREIGN KEY \(`jobId`\) REFERENCES `media_transfer_job`/);
    statements.length = 0;
    await migration.down(runner);
    assert.match(statements[0], /DROP FOREIGN KEY/);
    assert.match(statements[1], /DROP TABLE `media_transfer_event`/);
    assert.match(statements[2], /DROP TABLE `media_transfer_job`/);
});

test('転送マイグレーションは SQLite で up/down/up でき、既定値と外部キーの削除が機能する', async () => {
    const source = await new DataSource({ type: 'better-sqlite3', database: ':memory:' }).initialize();
    const runner = source.createQueryRunner();
    const migration = new AddMediaTransfer1794500000000();
    try {
        await migration.up(runner);
        await runner.query("INSERT INTO media_transfer_job (deviceId, objectId, title, mode, state, createdAt, updatedAt) VALUES (1, 'o', 't', 'move', 'QUEUED', 1, 1)");
        const row = (await runner.query('SELECT transferredBytes, finalizeSent, attempts FROM media_transfer_job'))[0];
        assert.equal(row.transferredBytes, 0);
        assert.equal(row.finalizeSent, 0);
        assert.equal(row.attempts, 1);
        await runner.query("INSERT INTO media_transfer_event (jobId, at, state) VALUES (1, 1, 'QUEUED')");
        await migration.down(runner);
        assert.deepEqual(await runner.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'media_transfer_%'"), []);
        await migration.up(runner);
    } finally {
        await runner.release();
        await source.destroy();
    }
});

test('転送 DB は未完了の同一ジョブの二重挿入を拒否し、完了後は再挿入できる', async () => {
    const source = await new DataSource({ type: 'better-sqlite3', database: ':memory:', entities: [MediaTransferJob, MediaTransferEvent] }).initialize();
    const runner = source.createQueryRunner();
    await new AddMediaTransfer1794500000000().up(runner);
    const db = new TransferJobDB({ getConnection: async () => source });
    try {
        const first = await db.insertJobIfNoUnfinished(jobRow(), { state: 'QUEUED', message: 'created', at: 10 });
        assert.ok(first.id > 0);
        await assert.rejects(() => db.insertJobIfNoUnfinished(jobRow({ createdAt: 2 }), { state: 'QUEUED', message: 'dup', at: 11 }), (err) => {
            assert.ok(err instanceof TransferError);
            assert.equal(err.code, 'ALREADY_UNFINISHED');
            return true;
        });
        assert.equal((await db.findUnfinishedByObject(1, 'obj-1')).id, first.id);

        // 受信ジョブ (機器も objectId も無い) は同一判定の対象外
        const received = await db.insertJobIfNoUnfinished(jobRow({ deviceId: null, objectId: null, mode: 'receive', state: 'TRANSFERRING' }), { state: 'TRANSFERRING', message: 'rcv', at: 12 });
        const received2 = await db.insertJobIfNoUnfinished(jobRow({ deviceId: null, objectId: null, mode: 'receive', state: 'TRANSFERRING' }), { state: 'TRANSFERRING', message: 'rcv', at: 13 });
        assert.notEqual(received.id, received2.id);

        await db.updateJob(first.id, { state: 'COMPLETED', finishedAt: 20 });
        await db.addEvent(first.id, { state: 'COMPLETED', message: 'done', at: 20 });
        const again = await db.insertJobIfNoUnfinished(jobRow({ createdAt: 3 }), { state: 'QUEUED', message: 'retry', at: 21 });
        assert.notEqual(again.id, first.id);

        const events = await db.findEvents(first.id);
        assert.deepEqual(events.map(event => event.state), ['QUEUED', 'COMPLETED']);
        assert.deepEqual((await db.findByStates(['QUEUED'])).map(job => job.id), [again.id]);
        const page = await db.findPage({ states: ['COMPLETED'], offset: 0, limit: 10 });
        assert.equal(page.total, 1);
        assert.equal(page.items[0].id, first.id);
        assert.equal((await db.findPage({ offset: 0, limit: 2 })).items.length, 2);
        assert.deepEqual(await db.findByStates([]), []);
        assert.equal(await db.findById(9999), null);
    } finally {
        await runner.release();
        await source.destroy();
    }
});
