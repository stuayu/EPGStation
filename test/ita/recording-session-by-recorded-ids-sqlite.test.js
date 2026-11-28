'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { DataSource } = require('typeorm');
const RecordingSession = require('../../dist/db/entities/RecordingSession').default;
const RecordingAttempt = require('../../dist/db/entities/RecordingAttempt').default;
const RecordingSessionDB = require('../../dist/model/db/RecordingSessionDB').default;

// 実際の TypeORM + better-sqlite3 で、録画 ID の一括取得 (IN 句) が録画ごとのセッションを返すことを確認する
test('findByRecordedIds returns sessions for the given recorded ids on a real sqlite engine', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epgstation-recording-session-'));
    const ds = new DataSource({
        type: 'better-sqlite3',
        database: path.join(dir, 'database.db'),
        entities: [RecordingSession, RecordingAttempt],
        synchronize: true,
    });
    await ds.initialize();
    try {
        const base = { reserveId: 1, channelId: 1, state: 'COMPLETED', scheduledStartAt: 1, scheduledEndAt: 2, retryCount: 0, createdAt: 1, updatedAt: 1, isTimeSpecified: false };
        await ds.getRepository(RecordingSession).insert([
            { ...base, recordedId: 10, resultStatus: 'partial' },
            { ...base, recordedId: 11, resultStatus: 'completed' },
            { ...base, recordedId: 99, resultStatus: 'failed' },
            { ...base, recordedId: null, resultStatus: 'failed' },
        ]);
        const db = new RecordingSessionDB({ getConnection: async () => ds }, { run: fn => fn() });
        const sessions = await db.findByRecordedIds([10, 11, 12]);
        assert.deepEqual(sessions.map(s => [s.recordedId, s.resultStatus]), [
            [10, 'partial'],
            [11, 'completed'],
        ]);
        assert.deepEqual(await db.findByRecordedIds([]), []);
    } finally {
        await ds.destroy();
    }
});
