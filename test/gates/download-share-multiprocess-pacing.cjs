'use strict';
// Two OS processes, independent file-backed SQLite handles, IPC only. No server startup or credentials.
const { fork } = require('node:child_process'),
    fs = require('node:fs/promises'),
    os = require('node:os'),
    path = require('node:path');
const assert = require('node:assert/strict'),
    { once } = require('node:events');
require('reflect-metadata');
const { DataSource } = require('typeorm');
const { reservePace } = require('../../dist/model/db/DownloadSharePacing');
const id = '11111111-1111-4111-8111-111111111111';
const open = f => new DataSource({ type: 'better-sqlite3', database: f }).initialize();
async function child(file) {
    const ds = await open(file);
    try {
        const go = once(process, 'message');
        process.send('ready');
        await go;
        const result = await reservePace(ds, id, 125000, 1, 1);
        process.send(result);
    } finally {
        await ds.destroy();
        process.disconnect();
    }
}
async function run() {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'epg-pace-process-')),
        file = path.join(dir, 'test.sqlite');
    const ds = await open(file),
        cs = [],
        exits = [];
    try {
        const q = ds.createQueryRunner();
        await new (require('../../dist/db/migrations/sqlite/1797600070000-AddDownloadShare').AddDownloadShare1797600070000)().up(
            q,
        );
        await new (require('../../dist/db/migrations/sqlite/1797600100000-DownloadSharePacing').DownloadSharePacing1797600100000)().up(
            q,
        );
        await ds.query(
            'INSERT INTO download_share(id,tokenHash,videoFileId,recordedId,createdBy,fileFingerprint,createdAt,expiresAt,limitsJson,stateJson) VALUES(?,?,1,1,1,?,0,?,?,?)',
            [id, '1'.repeat(64), '1'.repeat(64), Date.now() + 120000, '{}', '{}'],
        );
        const workers = [1, 2].map(() => {
            const c = fork(__filename, ['child', file], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
            cs.push(c);
            exits.push(once(c, 'exit'));
            return once(c, 'message');
        });
        await Promise.all(workers);
        const answers = cs.map(c => once(c, 'message'));
        cs.forEach(c => c.send('go'));
        const both = (await Promise.all(answers)).map(([answer]) => answer);
        assert.equal(both.filter(x => x.granted).length, 1);
        assert.equal(both.filter(x => !x.granted).length, 1);
        assert.ok((await Promise.all(exits)).every(([code]) => code === 0));
        console.log('Two OS processes: one grant and one wait for the same DB-time slot.');
    } finally {
        for (const c of cs) if (c.exitCode === null) c.kill();
        await Promise.allSettled(exits);
        await ds.destroy();
        await fs.rm(dir, { recursive: true, force: true });
    }
}
if (require.main === module)
    (process.argv[2] === 'child' ? child(process.argv[3]) : run()).catch(e => {
        console.error(e);
        process.exitCode = 1;
    });
