'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const path = require('node:path');
const { DataSource } = require('typeorm');
const RecordedDB = require('../../dist/model/db/RecordedDB').default;

test('ランキング用録画状態は指定番組 ID だけを SQLite から一括取得する', async () => {
    const source = new DataSource({
        type: 'better-sqlite3',
        database: ':memory:',
        synchronize: true,
        entities: [path.join(__dirname, '../../dist/db/entities/**/*.js')],
    });
    await source.initialize();
    try {
        const repository = source.getRepository('Recorded');
        for (const [programId, isRecording, recordingStatus] of [[101, false, 'completed'], [202, true, null], [303, false, 'failed']]) {
            await repository.save({
                reserveId: null, ruleId: null, programId, channelId: 1, isProtected: false,
                startAt: 1_000, endAt: 2_000, duration: 1_000, name: `fixture-${programId}`,
                halfWidthName: `fixture-${programId}`, isRecording, recordingStatus, endReason: null,
                dropLogFileId: null,
            });
        }
        const logger = { getLogger: () => ({ system: { error() {} } }) };
        const db = new RecordedDB({ getConnection: async () => source }, { run: fn => fn() }, {}, {}, logger);
        const rows = await db.findProgramIds([101, 202, 101]);
        assert.deepEqual(rows.map(row => row.programId).sort((a, b) => a - b), [101, 202]);
        assert.deepEqual(rows.map(row => row.isRecording).sort(), [false, true]);
        assert.deepEqual(await db.findProgramIds([]), []);
    } finally {
        await source.destroy();
    }
});
