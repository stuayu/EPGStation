'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const { DataSource } = require('typeorm');
const {
    AddRecordingAttemptBackend1794400000000,
} = require('../../dist/db/migrations/sqlite/1794400000000-AddRecordingAttemptBackend');
const RecordingSession = require('../../dist/db/entities/RecordingSession').default;
const RecordingAttempt = require('../../dist/db/entities/RecordingAttempt').default;
const RecordingSessionDB = require('../../dist/model/db/RecordingSessionDB').default;
const RecordingSessionApiModel = require('../../dist/model/api/recorded/RecordingSessionApiModel').default;

test('recording attempt backend migration は up/down/up でき、既存行は null で残る', async () => {
    const migration = new AddRecordingAttemptBackend1794400000000();
    const up = [];
    const down = [];
    await migration.up({ query: async sql => up.push(sql) });
    await migration.down({ query: async sql => down.push(sql) });
    const input = JSON.stringify({ up, down });
    const python = String.raw`
import json, sqlite3, sys
p=json.load(sys.stdin); db=sqlite3.connect(':memory:')
db.execute('CREATE TABLE recording_attempt (id integer PRIMARY KEY, sessionId integer NOT NULL, attemptNo integer NOT NULL)')
db.execute('INSERT INTO recording_attempt VALUES (1, 1, 1)')
for sql in p['up']: db.execute(sql)
cols={r[1] for r in db.execute("PRAGMA table_info('recording_attempt')")}
assert {'backendId','failoverReason'} <= cols
assert db.execute('SELECT backendId,failoverReason FROM recording_attempt WHERE id=1').fetchone() == (None,None)
db.execute("INSERT INTO recording_attempt (id,sessionId,attemptNo,backendId,failoverReason) VALUES (2,1,2,'standby','default: ECONNRESET')")
for sql in p['down']: db.execute(sql)
cols={r[1] for r in db.execute("PRAGMA table_info('recording_attempt')")}
assert not {'backendId','failoverReason'} & cols
assert db.execute('SELECT count(*) FROM recording_attempt').fetchone()[0] == 2
for sql in p['up']: db.execute(sql)
assert db.execute('SELECT count(*) FROM recording_attempt').fetchone()[0] == 2
`;
    const result = spawnSync('python3', ['-c', python], { input, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
});

test('実 sqlite で attempt の backendId / failoverReason を保存・取得し、API の応答へ載せる', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epgstation-recording-attempt-backend-'));
    const ds = new DataSource({
        type: 'better-sqlite3',
        database: path.join(dir, 'database.db'),
        entities: [RecordingSession, RecordingAttempt],
        synchronize: true,
    });
    await ds.initialize();
    try {
        const session = await ds.getRepository(RecordingSession).insert({
            reserveId: 1,
            channelId: 1,
            state: 'RECORDING',
            scheduledStartAt: 1,
            scheduledEndAt: 2,
            retryCount: 1,
            createdAt: 1,
            updatedAt: 1,
            isTimeSpecified: false,
            recordedId: 10,
        });
        const sessionId = session.identifiers[0].id;
        const base = { sessionId, requestedAt: 1, priority: 3, bytesReceived: 0 };
        await ds.getRepository(RecordingAttempt).insert([
            { ...base, attemptNo: 1, closeReason: 'upstream-eof', endedAt: 5 },
            { ...base, attemptNo: 2, backendId: 'standby', failoverReason: 'default: ECONNRESET' },
        ]);
        const db = new RecordingSessionDB({ getConnection: async () => ds }, { run: fn => fn() });
        const attempts = await db.findAttemptsBySessionId(sessionId);
        assert.deepEqual(attempts.map(a => [a.attemptNo, a.backendId, a.failoverReason]), [
            [1, null, null],
            [2, 'standby', 'default: ECONNRESET'],
        ]);

        const api = new RecordingSessionApiModel(db);
        const detail = await api.getByRecordedId(10);
        assert.deepEqual(
            detail.sessions[0].attempts.map(a => [a.attemptNo, a.backendId, a.failoverReason]),
            [
                [1, undefined, undefined],
                [2, 'standby', 'default: ECONNRESET'],
            ],
        );
    } finally {
        await ds.destroy();
    }
});
