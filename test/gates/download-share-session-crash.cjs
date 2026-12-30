'use strict';
// Only owned child + disposable SQLite. No external service, network, file transfer or credentials.
require('reflect-metadata');
const assert = require('node:assert/strict'),
    fs = require('node:fs/promises'),
    os = require('node:os'),
    path = require('node:path'),
    { fork } = require('node:child_process'),
    { once } = require('node:events');
const { DataSource } = require('typeorm');
const Store = require('../../dist/model/downloadShare/DownloadShareStore').default;
const DB = require('../../dist/model/db/DownloadShareDB').default;
const Share = require('../../dist/db/entities/DownloadShare').default,
    Control = require('../../dist/db/entities/DownloadShareControl').default;
const policy = require('../../dist/util/DownloadSharePolicy');
const open = file =>
    new DataSource({ type: 'better-sqlite3', database: file, entities: [Share, Control] }).initialize();
const wrap = ds => new Store(new DB({ getConnection: async () => ds }));
const admit = (store, id, key) =>
    store.mutate(
        id,
        Date.now(),
        (s, p) => policy.beginDownloadShareTransfer(s, p, Date.now(), key, true),
        undefined,
        1,
    );
async function child(file, id) {
    const ds = await open(file),
        s = wrap(ds);
    assert.equal((await admit(s, id, 'old-session')).allowed, true);
    assert.equal(
        (
            await s.mutate(id, Date.now(), (a, b) =>
                policy.reserveDownloadShareBytes(a, b, Date.now(), 'old-session', 123),
            )
        ).allowed,
        true,
    );
    process.on('message', () => {});
    process.send('reserved'); // no DB transaction held
}
async function run() {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'epg-dl-crash-')),
        file = path.join(dir, 'private.sqlite');
    let ds, c, exited;
    try {
        ds = await open(file);
        const q = ds.createQueryRunner();
        for (const m of ['1797600070000-AddDownloadShare', '1797600110000-DownloadShareActiveSlots'])
            await new (Object.values(require('../../dist/db/migrations/sqlite/' + m))[0])().up(q);
        const s = wrap(ds),
            now = Date.now(),
            obj = {
                createdBy: 1,
                recordedId: 2,
                videoFileId: 1,
                fileFingerprint: 'e'.repeat(64),
                limits: {
                    expiresAt: now + 86400000,
                    ipWindowMs: 3600000,
                    maxUniqueIps: 1,
                    requestWindowMs: 60000,
                    maxRequests: 100,
                    maxDownloadStarts: 8,
                    maxConcurrent: 2,
                    maxBytes: 10000,
                },
            };
        const first = await s.issue(obj, now),
            second = await s.issue(obj, now);
        c = fork(__filename, ['child', file, first.id], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
        const ready = once(c, 'message');
        exited = once(c, 'exit');
        await Promise.race([
            ready.then(([v]) => assert.equal(v, 'reserved')),
            exited.then(() => {
                throw Error('owner exited before admission');
            }),
        ]);
        assert.equal((await admit(s, second.id, 'challenger')).reason, 'globalConcurrency');
        c.kill('SIGKILL');
        const [, signal] = await exited;
        assert.equal(signal, 'SIGKILL');
        await ds.destroy();
        ds = await open(file);
        const restarted = wrap(ds);
        await restarted.pruneAccessWindows(now + 3600000);
        const old = (await restarted.list(10, 0, Date.now())).find(r => r.id === first.id);
        assert.deepEqual([old.revokedReason, old.activeTransfers, old.reservedBytes, old.sentBytes], [null, 1, 123, 0]);
        assert.equal((await admit(restarted, second.id, 'still-blocked')).reason, 'globalConcurrency');
        await restarted.revoke(first.id, Date.now());
        assert.equal(await restarted.sharedOccupancy(), 1);
        await restarted.pruneAccessWindows(Date.now());
        assert.equal(await restarted.sharedOccupancy(), 0);
        await restarted.settle(first.id, 'old-session', 123, true);
        const after = (await restarted.list(10, 0, Date.now())).find(r => r.id === first.id);
        assert.deepEqual(
            [after.revokedReason, after.activeTransfers, after.reservedBytes, after.sentBytes],
            ['manual', 0, 0, 123],
        );
        assert.equal((await admit(restarted, second.id, 'new-owner')).allowed, true);
        console.log(
            'Owner process SIGKILL after reserving 123B: restart/1h inactivity cannot refund or reuse slot. Irreversible targeted revoke + CAS reconciliation charges exactly once; unrelated link then admitted.',
        );
    } finally {
        if (c && c.exitCode === null && c.signalCode === null) c.kill('SIGKILL');
        if (exited) await exited;
        if (ds?.isInitialized) await ds.destroy();
        await fs.rm(dir, { recursive: true, force: true });
    }
}
if (require.main === module)
    (process.argv[2] === 'child' ? child(process.argv[3], process.argv[4]) : run()).catch(e => {
        console.error(e);
        process.exitCode = 1;
    });
