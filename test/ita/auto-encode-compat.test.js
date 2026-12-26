'use strict';
// 既定の SQLite で、自動エンコードが従来 (録画完了イベントから直接積む方式) と同じジョブになること、
// 「エンコード後に元ファイルを削除」が効くこと、キューが止まり続けないことを確認する。
require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { DataSource } = require('typeorm');
const { receiver, seed } = require('../support/auto-encode-outbox-probe.cjs');
const Handoff = require('../../dist/model/service/encode/AutoEncodeHandoff');

async function fixture(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epg-encode-compat-'));
    const db = await new DataSource({
        type: 'better-sqlite3',
        database: path.join(dir, 'app.db'),
        entities: [path.resolve(__dirname, '../../dist/db/entities/*.js')],
        synchronize: true,
    }).initialize();
    t.after(async () => {
        await db.destroy();
        fs.rmSync(dir, { recursive: true, force: true });
    });
    return { dir, db };
}

async function deliver(db, dir, input) {
    const owner = randomUUID();
    await Handoff.persistAutoEncodeFinish(db, input, owner);
    const { m, st } = receiver(dir);
    await m.restore();
    await Handoff.drainAutoEncode(db, owner, m, () => true);
    return { m, items: (await st.load()).items };
}

test('配送されるジョブは従来の録画完了時の指定と一致し、元ファイル削除の指定も引き継ぐ', async t => {
    for (const [wanted, status, expected] of [
        [true, 'completed', true],
        [false, 'completed', false],
        [true, 'partial', false],
    ]) {
        const { dir, db } = await fixture(t);
        const v = await seed(db, 4001);
        v.reserve.isDeleteOriginalAfterEncode = wanted;
        v.status = status;
        const { items } = await deliver(db, dir, v);
        assert.deepEqual(
            items.map(({ encodeId: _id, ...job }) => job),
            [1, 2, 3].map(n => ({
                recordedId: 4001,
                sourceVideoFileId: v.sourceId,
                parentDir: 'qa',
                directory: `slot-${n}`,
                mode: n === 3 ? 'qa-3' : 'qa',
                removeOriginal: expected,
            })),
            `${wanted} ${status}`,
        );
    }
});

test('再起動で確定した録画も従来どおりエンコードし、元ファイルは削除しない', async t => {
    const { dir, db } = await fixture(t);
    const v = await seed(db, 4101);
    Object.assign(v, { recovered: true, status: 'partial', endReason: 'process-restart' });
    const { items } = await deliver(db, dir, v);
    assert.equal(items.length, 3);
    assert.ok(items.every(x => x.removeOriginal === false));
});

test('元ファイル削除の直前に、その録画の受領済みの依頼だけがガードを解く', async t => {
    const { dir, db } = await fixture(t);
    const v = await seed(db, 4201);
    await deliver(db, dir, v);
    assert.equal(await Handoff.autoEncodeBlocksDeletion(db, 4201), true);
    await Handoff.releaseAutoEncodeSource(db, 4201, v.sourceId + 1);
    assert.equal(await Handoff.autoEncodeBlocksDeletion(db, 4201), true, '別の元ファイル');
    await Handoff.releaseAutoEncodeSource(db, 4201, v.sourceId);
    assert.equal(await Handoff.autoEncodeBlocksDeletion(db, 4201), false);

    const pending = await seed(db, 4202);
    await Handoff.persistAutoEncodeFinish(db, pending, randomUUID());
    await Handoff.releaseAutoEncodeSource(db, 4202, pending.sourceId);
    assert.equal(await Handoff.autoEncodeBlocksDeletion(db, 4202), true, '未受領は解かない');
    await Handoff.discardAutoEncode(db, 4202);
    assert.equal(await Handoff.autoEncodeBlocksDeletion(db, 4202), false, '利用者の削除は依頼を破棄する');
});
