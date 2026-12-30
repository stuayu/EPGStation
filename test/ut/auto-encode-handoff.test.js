'use strict';
// 自動エンコードの依頼で、元ファイルを削除する/残す判定と、元ファイルの保護が外れる条件を固定する。
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { DataSource } = require('typeorm');
const Handoff = require('../../dist/model/service/encode/AutoEncodeHandoff');

async function database(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epg-encode-handoff-'));
    const db = await new DataSource({
        type: 'better-sqlite3',
        database: path.join(dir, 'app.db'),
        synchronize: true,
        entities: [path.join(__dirname, '../../dist/db/entities/*.js')],
    }).initialize();
    t.after(async () => {
        await db.destroy();
        fs.rmSync(dir, { recursive: true, force: true });
    });
    return db;
}

async function seed(db, id, { video = {}, reserve = {}, session = {} } = {}) {
    const sourceId = id + 1000;
    const reserveId = id + 2000;
    const sessionId = id + 3000;
    await db.getRepository('Recorded').insert({
        id,
        reserveId,
        channelId: 1,
        startAt: 1000,
        endAt: 2000,
        duration: 1000,
        isRecording: true,
        name: '合成録画',
        halfWidthName: 'test',
    });
    await db.getRepository('VideoFile').insert({
        id: sourceId,
        recordedId: id,
        parentDirectoryName: 'rec',
        filePath: `${id}.ts`,
        type: 'ts',
        name: 'TS',
        size: 188,
        isExternalFile: false,
        ...video,
    });
    await db.getRepository('RecordingSession').insert({
        id: sessionId,
        reserveId,
        recordedId: id,
        channelId: 1,
        state: 'FINALIZING',
        scheduledStartAt: 1000,
        scheduledEndAt: 2000,
        createdAt: 1000,
        updatedAt: 1000,
        ...session,
    });
    return {
        reserve: { id: reserveId, encodeMode1: 'h264', isDeleteOriginalAfterEncode: true, ...reserve },
        recordedId: id,
        sourceId,
        sessionId,
        status: 'completed',
        endReason: 'schedule-end',
        defaultDirectory: 'rec',
        recovered: false,
    };
}

const outbox = (db, recordedId) => db.getRepository('AutoEncodeOutbox').findOneBy({ recordedId });
const jobsOf = async (db, recordedId) => JSON.parse((await outbox(db, recordedId)).payload).jobs;

/** 受領を記録するだけの受け手。実際のエンコードは起動しない。 */
function receiver() {
    const ledger = randomUUID();
    const receipts = new Map();
    let next = 1;
    const self = {
        receipts,
        admitted: [],
        identity: () => ledger,
        arm: async () => {},
        receipt: async delivery => receipts.get(delivery) ?? null,
        admit: async (delivery, _digest, jobs) => {
            const ids = jobs.map(() => next++);
            self.admitted.push(...jobs);
            receipts.set(delivery, { ids, active: true });
            return ids;
        },
    };
    return self;
}

for (const [label, wanted, status, recovered, expected] of [
    ['指定ありの正常完了は削除する', true, 'completed', false, true],
    ['指定なしは残す', false, 'completed', false, false],
    ['指定が未設定なら残す', undefined, 'completed', false, false],
    ['不完全な録画は残す', true, 'partial', false, false],
    ['再起動で回収した録画は残す', true, 'completed', true, false],
]) {
    test(`元ファイル削除の判定: ${label}`, async t => {
        const db = await database(t);
        const v = await seed(db, 1, { reserve: { isDeleteOriginalAfterEncode: wanted } });
        Object.assign(v, { status, recovered });
        const owner = randomUUID();
        await Handoff.persistAutoEncodeFinish(db, v, owner);
        const payload = JSON.parse((await outbox(db, 1)).payload);
        assert.equal(payload.requestedRemoveOriginal, expected);
        assert.deepEqual(
            payload.jobs.map(j => j.removeOriginal),
            [expected],
        );
        const recv = receiver();
        assert.equal(await Handoff.drainAutoEncode(db, owner, recv, () => true), 1);
        assert.deepEqual(
            recv.admitted.map(j => j.removeOriginal),
            [expected],
        );
    });
}

test('保存先とディレクトリは指定を使い、未指定は既定の保存先になる', async t => {
    const db = await database(t);
    const v = await seed(db, 1, {
        reserve: { encodeMode3: 'h265', encodeParentDirectoryName3: 'other', encodeDirectory3: 'sub' },
    });
    await Handoff.persistAutoEncodeFinish(db, v, randomUUID());
    assert.deepEqual(
        (await jobsOf(db, 1)).map(j => [j.mode, j.parentDir, j.directory, j.sourceVideoFileId]),
        [
            ['h264', 'rec', undefined, v.sourceId],
            ['h265', 'other', 'sub', v.sourceId],
        ],
    );
});

test('完了していない結果や不正な指定では何も確定しない', async t => {
    const db = await database(t);
    const v = await seed(db, 1);
    const owner = randomUUID();
    for (const bad of [
        { status: 'failed' },
        { status: null },
        { endReason: 'canceled' },
        { endReason: 'write-error' },
        { recordedId: 0 },
        { reserve: { id: v.reserve.id } },
    ]) {
        await assert.rejects(Handoff.persistAutoEncodeFinish(db, { ...v, ...bad }, owner), /EvidenceMissing/);
    }
    for (const reserve of [
        { encodeMode1: '' },
        { encodeParentDirectoryName1: '' },
        { encodeDirectory1: 5 },
    ]) {
        await assert.rejects(
            Handoff.persistAutoEncodeFinish(db, { ...v, reserve: { ...v.reserve, ...reserve } }, owner),
            /InvalidOptions/,
        );
    }
    await assert.rejects(
        Handoff.persistAutoEncodeFinish(db, { ...v, reserve: { ...v.reserve, encodeMode1: 'x'.repeat(50000) } }, owner),
        /PayloadTooLarge/,
    );
    await assert.rejects(Handoff.persistAutoEncodeFinish(db, { ...v, sessionId: 9999 }, owner), /SessionChanged/);
    assert.equal((await db.getRepository('Recorded').findOneBy({ id: 1 })).isRecording, true);
    assert.equal(await outbox(db, 1), null);
});

test('元ファイルや録画元を確認できない依頼は実行せず要確認にする', async t => {
    const db = await database(t);
    const owner = randomUUID();
    const cases = [
        [1, { video: { type: 'encoded' } }],
        [2, { video: { isExternalFile: true } }],
        [3, { video: { parentDirectoryName: 'tmp' } }],
    ];
    for (const [id, options] of cases) {
        await Handoff.persistAutoEncodeFinish(db, await seed(db, id, options), owner);
    }
    await Handoff.persistAutoEncodeFinish(db, { ...(await seed(db, 4)), sourceId: null }, owner);
    await Handoff.persistAutoEncodeFinish(db, { ...(await seed(db, 5)), sessionId: null }, owner);
    await Handoff.persistAutoEncodeFinish(db, await seed(db, 6), 'not-a-uuid');
    for (let id = 1; id <= 6; id++) {
        assert.equal((await outbox(db, id)).state, 'review', `recorded ${id}`);
        assert.equal(await Handoff.autoEncodeBlocksDeletion(db, id), true);
    }
    const recv = receiver();
    assert.equal(await Handoff.drainAutoEncode(db, owner, recv, () => true), 0);
    assert.deepEqual(recv.admitted, []);
});

test('確定後に依頼内容・元ファイル・録画結果が変わった場合は配送しない', async t => {
    const db = await database(t);
    const owner = randomUUID();
    for (let id = 1; id <= 4; id++) await Handoff.persistAutoEncodeFinish(db, await seed(db, id), owner);
    const repo = db.getRepository('AutoEncodeOutbox');
    await repo.update({ recordedId: 1 }, { payload: '{}' });
    await db.getRepository('VideoFile').update({ recordedId: 2 }, { filePath: 'replaced.ts' });
    await db.getRepository('VideoFile').delete({ recordedId: 3 });
    await db.getRepository('Recorded').update({ id: 4 }, { endReason: 'canceled' });
    const recv = receiver();
    assert.equal(await Handoff.drainAutoEncode(db, owner, recv, () => true), 0);
    for (let id = 1; id <= 4; id++) assert.equal((await outbox(db, id)).state, 'review', `recorded ${id}`);
    assert.deepEqual(recv.admitted, []);
});

test('受け手が受け付けられない・停止中・受領が不正な場合は依頼を保持する', async t => {
    const db = await database(t);
    const owner = randomUUID();
    await Handoff.persistAutoEncodeFinish(db, await seed(db, 1), owner);
    const recv = receiver();
    assert.equal(await Handoff.drainAutoEncode(db, 'bad-owner', recv, () => true), 0);
    assert.equal(await Handoff.drainAutoEncode(db, owner, recv, () => false), 0);
    assert.equal(await Handoff.drainAutoEncode(db, owner, { ...recv, identity: () => null }, () => true), 0);
    assert.equal(await Handoff.drainAutoEncode(db, owner, { ...recv, canTakeNew: () => false }, () => true), 0);
    assert.equal((await outbox(db, 1)).ledger, null);
    await assert.rejects(
        Handoff.drainAutoEncode(db, owner, { ...recv, admit: async () => [] }, () => true),
        /ReceiptInvalid/,
    );
    assert.equal((await outbox(db, 1)).state, 'pending');
    assert.equal(await Handoff.autoEncodeBlocksDeletion(db), true);
});

test('受領済みの依頼は、エンコードが終わるまで元ファイルを保護する', async t => {
    const db = await database(t);
    const owner = randomUUID();
    const v = await seed(db, 1);
    await Handoff.persistAutoEncodeFinish(db, v, owner);
    const recv = receiver();
    await Handoff.drainAutoEncode(db, owner, recv, () => true);
    const cursor = { pending: 99, accepted: 99 };
    await Handoff.drainAutoEncode(db, owner, recv, () => true, cursor);
    assert.equal((await outbox(db, 1)).state, 'accepted');
    assert.equal(await Handoff.autoEncodeHoldsFile(db, 1, v.sourceId), true);
    assert.equal(await Handoff.autoEncodeHoldsFile(db, 1, v.sourceId + 1), false);

    for (const value of recv.receipts.values()) value.active = false;
    await Handoff.drainAutoEncode(db, owner, recv, () => true);
    assert.equal((await outbox(db, 1)).state, 'retired');
    assert.equal(await Handoff.autoEncodeBlocksDeletion(db, 1), false);
});

test('動画の削除は、その動画を元にする依頼だけを破棄する', async t => {
    const db = await database(t);
    const v = await seed(db, 1);
    await Handoff.persistAutoEncodeFinish(db, v, randomUUID());
    await Handoff.discardAutoEncodeForFile(db, 1, v.sourceId + 1);
    assert.equal((await outbox(db, 1)).state, 'pending');
    await Handoff.discardAutoEncodeForFile(db, 1, v.sourceId);
    assert.equal((await outbox(db, 1)).state, 'retired');
});

test('確定できなかった録画の依頼は要確認で残し、元ファイルの削除を指定しない', async t => {
    const db = await database(t);
    const v = await seed(db, 1);
    await Handoff.persistAutoEncodeReview(db, { ...v, sourceId: null }, 'not-a-uuid');
    const row = await outbox(db, 1);
    assert.equal(row.state, 'review');
    assert.equal(row.owner, null);
    assert.deepEqual(
        (await jobsOf(db, 1)).map(j => j.removeOriginal),
        [false],
    );
    // 元ファイルが分からない依頼は、どの動画の削除でも失われ得るとみなす
    assert.equal(await Handoff.autoEncodeHoldsFile(db, 1, 12345), true);
    await db.getRepository('AutoEncodeOutbox').update({ recordedId: 1 }, { payload: '{broken' });
    assert.equal(await Handoff.autoEncodeHoldsFile(db, 1, 12345), true);
});

test('outbox を使う条件は、エンコード指定があり同時実行数が 0 でないこと', () => {
    const reserve = { encodeMode1: null, encodeMode2: 'h264', encodeMode3: null };
    assert.equal(Handoff.usesAutoEncodeOutbox(reserve, {}), true);
    assert.equal(Handoff.usesAutoEncodeOutbox(reserve, { concurrentEncodeNum: 0 }), false);
    assert.equal(Handoff.usesAutoEncodeOutbox({}, { concurrentEncodeNum: 1 }), false);
    assert.equal(Handoff.validUuid(randomUUID()), true);
    assert.equal(Handoff.validUuid(1), false);
});
