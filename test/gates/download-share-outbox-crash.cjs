'use strict';
// Kill only the forked fixture after commit and before any adapter is constructed.
// Delivered means in-memory mock acceptance, never an external recipient.
require('reflect-metadata');
const assert = require('node:assert/strict'),
    { fork } = require('node:child_process'),
    { once } = require('node:events'),
    fs = require('node:fs/promises'),
    os = require('node:os'),
    path = require('node:path'),
    { DataSource } = require('typeorm');
const Queue = require('../../dist/db/entities/NotificationQueue').default,
    Share = require('../../dist/db/entities/DownloadShare').default,
    Control = require('../../dist/db/entities/DownloadShareControl').default,
    Audit = require('../../dist/db/entities/DownloadShareAudit').default,
    DB = require('../../dist/model/db/DownloadShareDB').default,
    Store = require('../../dist/model/downloadShare/DownloadShareStore').default,
    QueueDB = require('../../dist/model/db/NotificationQueueDB').default,
    Dispatcher = require('../../dist/model/notification/NotificationDispatcher').default,
    { selectShareTargets } = require('../../dist/model/notification/DownloadShareNotice'),
    { revokeDownloadShare } = require('../../dist/util/DownloadSharePolicy');
const targets = ['one', 'two'].map(name => ({ name, type: 'webhook', url: 'https://fixture.invalid/' + name }));
const open = f =>
    new DataSource({ type: 'better-sqlite3', database: f, entities: [Queue, Share, Control, Audit] }).initialize();
async function child(file, id) {
    const c = await open(file),
        s = new Store(new DB({ getConnection: async () => c }));
    const revoked = await s.mutate(
        id,
        Date.now(),
        a => revokeDownloadShare(a, 'bytes'),
        async () => ({ targets: selectShareTargets(targets) }),
    );
    assert.equal(revoked.reason, 'bytes');
    process.on('message', () => {});
    process.send('committed');
}
async function run() {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'epg-outbox-crash-')),
        file = path.join(dir, 'private.sqlite');
    let a, b, c, exited;
    try {
        a = await open(file);
        const q = a.createQueryRunner();
        for (const m of [
            '1785092000000-AddNotificationQueue',
            '1797600070000-AddDownloadShare',
            '1797600080000-AddDownloadShareAudit',
            '1797600090000-AtomicDownloadShareAudit',
        ])
            await new (Object.values(require('../../dist/db/migrations/sqlite/' + m))[0])().up(q);
        const s = new Store(new DB({ getConnection: async () => a })),
            now = Date.now();
        const x = await s.issue(
            {
                videoFileId: 1,
                recordedId: 2,
                createdBy: 1,
                fileFingerprint: 'b'.repeat(64),
                limits: {
                    expiresAt: now + 60000,
                    ipWindowMs: 60000,
                    maxUniqueIps: 4,
                    requestWindowMs: 60000,
                    maxRequests: 5,
                    maxDownloadStarts: 4,
                    maxConcurrent: 1,
                    maxBytes: 800,
                },
            },
            now,
        );
        c = fork(__filename, ['child', file, x.id], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
        const ready = once(c, 'message');
        exited = once(c, 'exit');
        await Promise.race([
            ready.then(([v]) => assert.equal(v, 'committed')),
            exited.then(() => {
                throw Error('owner exited before commit');
            }),
        ]);
        c.kill('SIGKILL');
        assert.equal((await exited)[1], 'SIGKILL');
        await a.destroy();
        a = await open(file);
        b = await open(file);
        const seen = [];
        const worker = ds => {
            const w = Object.create(Dispatcher.prototype);
            w.queueDB = new QueueDB({ getConnection: async () => ds });
            w.configuration = {
                getConfig: () => ({
                    auth: {
                        enabled: true,
                        allowAnonymous: false,
                        downloadShare: { enabled: true, notifyOnAutoRevoke: true },
                    },
                }),
            };
            w.getConfig = async () => ({ targets });
            w.deliverOnce = async (t, e) => {
                seen.push([t.name, e.id]);
                return true;
            };
            return w;
        };
        const wa = worker(a),
            wb = worker(b);
        await Promise.all([wa.processQueue(), wb.processQueue()]);
        await wa.processQueue();
        assert.deepEqual(seen.map(v => v[0]).sort(), ['one', 'two']);
        assert.equal(new Set(seen.map(v => v[1])).size, 1);
        assert.equal(await a.getRepository(Queue).countBy({ status: 'sent' }), 2);
        assert.equal(await a.getRepository(Audit).countBy({ shareId: x.id, event: 'autoRevoked' }), 1);
        console.log(
            'SIGKILL after committed transition, before first delivery: 1 audit, 1 event ID, 2 pinned targets, exactly 1 mock attempt each across 2 restarted workers.',
        );
    } finally {
        if (c && c.exitCode === null && c.signalCode === null) c.kill('SIGKILL');
        if (exited) await exited;
        if (a?.isInitialized) await a.destroy();
        if (b?.isInitialized) await b.destroy();
        await fs.rm(dir, { recursive: true, force: true });
    }
}
if (require.main === module)
    (process.argv[2] === 'child' ? child(process.argv[3], process.argv[4]) : run()).catch(e => {
        console.error(e);
        process.exitCode = 1;
    });
