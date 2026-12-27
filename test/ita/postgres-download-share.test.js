'use strict';
// 録画ダウンロード共有を実際の PostgreSQL で確かめる。認可と同時接続数の制限は DB の
// ロックとトリガーに依存するので、並行実行を含めて確認する。
// EPGSTATION_TEST_PG=postgres://user:password@host:port/database を指定したときだけ実行する
const assert = require('node:assert/strict');
const test = require('node:test');

require('reflect-metadata');

const url = process.env.EPGSTATION_TEST_PG;
const skip = url === undefined ? 'EPGSTATION_TEST_PG が未設定' : false;

test('PostgreSQL: ダウンロード共有', { skip }, async t => {
    const { Client } = require('pg');
    const DBOperator = require('../../dist/model/db/DBOperator').default;
    const DownloadShareDB = require('../../dist/model/db/DownloadShareDB').default;
    const DownloadShareStore = require('../../dist/model/downloadShare/DownloadShareStore').default;
    const { checkRoster } = require('../../dist/model/db/DownloadShareClusterLoad');
    const { beginDownloadShareTransfer } = require('../../dist/util/DownloadSharePolicy');

    const base = new URL(url);
    const database = `epgs_share_${process.pid}`;
    const admin = new Client({ connectionString: url });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${database}`);
    const config = {
        dbtype: 'postgres',
        postgres: {
            host: base.hostname,
            port: Number(base.port || 5432),
            user: decodeURIComponent(base.username),
            password: decodeURIComponent(base.password),
            database,
        },
    };
    const logger = { getLogger: () => ({ system: { info() {}, warn() {}, error() {}, debug() {} } }) };
    const op = new DBOperator(logger, { getConfig: () => config });
    t.after(async () => {
        await op.closeConnection();
        await admin.query(`DROP DATABASE ${database} WITH (FORCE)`);
        await admin.end();
    });

    const ds = await op.getConnection();
    const db = new DownloadShareDB(op);
    const store = new DownloadShareStore(db);
    const now = Date.now();
    const limits = {
        expiresAt: now + 3600000,
        ipWindowMs: 3600000,
        maxUniqueIps: 2,
        requestWindowMs: 60000,
        maxRequests: 120,
        maxDownloadStarts: 100,
        maxConcurrent: 4,
        maxBytes: 1000000,
    };
    const issue = () =>
        store.issue({ videoFileId: 1, recordedId: 2, createdBy: 3, fileFingerprint: 'a'.repeat(64), limits }, now);
    const audit = async () => (await ds.query('select event from download_share_audit order by id')).map(r => r.event);
    const slots = async id =>
        (await ds.query('select activeslotcount as n from download_share where id = $1', [id]))[0].n;
    // 転送を 1 本開始した状態の stateJson を作る
    const admit = async (id, maximum) => {
        const share = await db.findId(id);
        const state = JSON.parse(share.stateJson);
        const previous = state.active?.length ?? 0;
        state.active = [...(state.active ?? []), { id: `${id}-${previous}`, expiresAt: now + 60000, bytes: 1 }];
        return db.compareAndAdmit(id, share.revision, JSON.stringify(state), previous, maximum);
    };

    await t.test('発行と失効が、監査の記録と一緒に確定する', async () => {
        assert.equal(await db.isStopped(), false);
        const { id, token } = await issue();
        assert.equal((await store.findToken(token)).id, id);
        assert.equal(await db.isActive(id, Date.now()), true);
        assert.equal(await store.revoke(id, Date.now()), 1);
        assert.equal(await db.isActive(id, Date.now()), false);
        assert.deepEqual(await audit(), ['issued', 'revoked']);
    });

    await t.test('停止中は発行できず、停止で有効な共有が失効する', async () => {
        const { id } = await issue();
        assert.equal(await db.changeControl('stop', 1, Date.now(), false), 1);
        assert.equal(await db.isStopped(), true);
        assert.equal(await db.isActive(id, Date.now()), false);
        await assert.rejects(issue(), /DownloadShareStopped/);
        assert.equal(await db.changeControl('resume', 1, Date.now(), false), 1 - 1);
        assert.equal(await db.isStopped(), false);
    });

    await t.test('同時に始めても、全体の同時接続数の上限を超えない', async () => {
        await db.changeControl('stop', 1, Date.now(), true);
        await db.changeControl('resume', 1, Date.now(), false);
        await ds.query('update download_share set statejson = \'{"active":[]}\'');
        const ids = [];
        for (let i = 0; i < 6; i++) ids.push((await issue()).id);
        const results = await Promise.all(ids.map(id => admit(id, 2)));
        assert.equal(results.filter(r => r === 'granted').length, 2);
        assert.equal(results.filter(r => r === 'full').length, 4);
        assert.equal(await db.sharedOccupancy(), 2);
        assert.equal(await slots(ids[results.indexOf('granted')]), 1);
    });

    await t.test('壊れた状態は、空き枠ではなく上限超えとして数える', async () => {
        const { id } = await issue();
        for (const value of ['not json', '{}', '{"active":1}', '[]']) {
            await ds.query('update download_share set statejson = $1 where id = $2', [value, id]);
            assert.equal(await slots(id), 65, value);
        }
        await ds.query('update download_share set statejson = \'{"active":[]}\' where id = $1', [id]);
    });

    await t.test('帯域の予約は、前の分が終わるまで待たせる', async () => {
        const { id } = await issue();
        const first = await db.reservePace(id, 1048576, 1, 1);
        assert.equal(first.granted, true);
        const second = await db.reservePace(id, 1048576, 1, 1);
        assert.equal(second.granted, false);
        assert.equal(second.delayMs, 250);
    });

    await t.test('負荷の共有は、同じ名前の別プロセスを衝突として扱う', async () => {
        const rates = { maxTotalMbps: 10, maxTotalConcurrent: 4, busyTotalMbps: 1 };
        const raw = { epoch: '11111111-1111-1111-1111-111111111111', member: 'a', members: ['a'] };
        const roster = checkRoster(raw, rates);
        const owner = '22222222-2222-2222-2222-222222222222';
        await db.publishLoad(roster, owner, 'idle', await db.loadClock());
        assert.equal(await db.observeLoad(roster), 'idle');
        await db.publishLoad(roster, owner, 'busy', await db.loadClock());
        assert.equal(await db.observeLoad(roster), 'busy');
        await db.publishLoad(roster, owner.replace('2', '3'), 'idle', await db.loadClock());
        assert.equal(await db.observeLoad(roster), 'unknown');
    });

    await t.test('自動失効は通知の予定と一緒に一度だけ確定する', async () => {
        const { id } = await issue();
        const share = await db.findId(id);
        const plan = { targets: [{ name: 'n', fingerprint: 'b'.repeat(64) }] };
        const revoke = () => db.revokeAndQueue(id, share.revision, share.stateJson, 2, Date.now(), 'bytes', plan);
        const results = await Promise.all([revoke(), revoke()]);
        assert.deepEqual(results.sort(), [false, true]);
        assert.equal((await ds.query('select count(*) as n from notification_queue'))[0].n, 1);
    });

    await t.test('期限切れは DB の時刻で失効させる', async () => {
        const { id } = await issue();
        await ds.query('update download_share set expiresat = 1 where id = $1', [id]);
        const share = await db.findId(id);
        assert.equal(await db.compareAndSwap(id, share.revision, share.stateJson, { at: 0, reason: 'expired' }), true);
        const after = await db.findId(id);
        assert.equal(after.revokedReason, 'expired');
        assert.ok(Math.abs(after.revokedAt - Date.now()) < 60000);
    });
});
