'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const { DataSource } = require('typeorm');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const VideoFile = require('../../dist/db/entities/VideoFile').default;
const Recorded = require('../../dist/db/entities/Recorded').default;
const VideoFileDB = require('../../dist/model/db/VideoFileDB').default;

const entitiesDir = path.resolve(__dirname, '../../dist/db/entities');
const allEntities = fs
    .readdirSync(entitiesDir)
    .filter(name => name.endsWith('.js'))
    .map(name => Object.values(require(path.join(entitiesDir, name))).find(value => typeof value === 'function'))
    .filter(Boolean);

test('VideoFileDB: 取り込みで追加した外部ファイルだけを取り出し、取り込み状態を更新・解除できる (実 SQLite)', async () => {
    const dataSource = new DataSource({
        type: 'better-sqlite3',
        database: ':memory:',
        entities: allEntities,
        synchronize: true,
        logging: false,
    });
    await dataSource.initialize();
    try {
        const op = { getConnection: async () => dataSource, convertBoolean: value => (value ? 1 : 0) };
        const db = new VideoFileDB(op, { run: fn => fn() }, { getLogger: () => ({ system: { info() {}, warn() {}, error() {} } }) });

        const recorded = new Recorded();
        Object.assign(recorded, { duration: 1, halfWidthName: 'n', ruleId: null, programId: null, channelId: 1, startAt: 1, endAt: 2, name: 'n', description: null, extended: null, rawExtended: null, genre1: null, subGenre1: null, videoType: null, videoResolution: null, videoStreamContent: null, videoComponentType: null, audioSamplingRate: null, audioComponentType: null, isRecording: false, isProtected: false, isEncoding: false });
        const saved = await dataSource.getRepository(Recorded).save(recorded);

        const make = (filePath, isExternalFile) => {
            const video = new VideoFile();
            Object.assign(video, { parentDirectoryName: isExternalFile ? 'edcb' : 'recorded', filePath, type: 'ts', name: filePath, size: 1, isExternalFile, recordedId: saved.id });
            return video;
        };
        const normalId = await db.insertOnce(make('own.ts', false));
        const externalA = await db.insertOnce(make('a.ts', true));
        const externalB = await db.insertOnce(make('b.ts', true));

        // 外部ファイルだけが、id 順で取れる。新規の行は状態なし
        const externals = await db.findExternal();
        assert.deepEqual(externals.map(v => v.id), [externalA, externalB]);
        assert.equal(externals[0].importStatus, null);
        assert.equal(externals[0].importStatusAt, null);

        await db.updateImportStatus(externalA, 'missing', 1700000000000);
        await db.updateImportStatus(externalB, 'detached', 1700000001000);
        const marked = await db.findExternal();
        assert.equal(marked[0].importStatus, 'missing');
        assert.equal(Number(marked[0].importStatusAt), 1700000000000);
        assert.equal(marked[1].importStatus, 'detached');

        // 通常のファイルは影響を受けない
        assert.equal((await db.findId(normalId)).importStatus, null);

        // null で正常へ戻すと、時刻も消える (時刻を渡しても残さない)
        await db.updateImportStatus(externalA, null, 1700000002000);
        const cleared = await db.findId(externalA);
        assert.equal(cleared.importStatus, null);
        assert.equal(cleared.importStatusAt, null);
    } finally {
        await dataSource.destroy();
    }
});
