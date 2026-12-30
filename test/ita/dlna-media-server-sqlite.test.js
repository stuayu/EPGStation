'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DataSource } = require('typeorm');
const RecordedDB = require('../../dist/model/db/RecordedDB').default;
const DlnaLibrary = require('../../dist/model/dlna/server/DlnaLibrary').default;
const DlnaContentDirectory = require('../../dist/model/dlna/server/DlnaContentDirectory').default;
const Recorded = require('../../dist/db/entities/Recorded').default;
const VideoFile = require('../../dist/db/entities/VideoFile').default;
const Thumbnail = require('../../dist/db/entities/Thumbnail').default;
const Series = require('../../dist/db/entities/Series').default;
const RecordedSeriesLink = require('../../dist/db/entities/RecordedSeriesLink').default;

const BASE = 'http://192.168.1.10:8200';

const openDb = async () => {
    const dataSource = new DataSource({
        type: 'better-sqlite3',
        database: ':memory:',
        synchronize: true,
        logging: false,
        entities: [path.join(__dirname, '../../dist/db/entities/**/*.js')],
    });
    await dataSource.initialize();
    const logger = { getLogger: () => ({ system: { error() {} } }) };
    const op = { getConnection: async () => dataSource };
    const retry = { run: fn => fn() };
    const db = new RecordedDB(op, retry, {}, {}, logger);
    return { dataSource, db };
};

const addRecorded = async (dataSource, fields, fileName) => {
    const recorded = await dataSource.getRepository(Recorded).save({
        reserveId: null,
        ruleId: null,
        programId: null,
        channelId: 1000,
        channelName: 'テレビA',
        halfWidthChannelName: 'TVA',
        isProtected: false,
        startAt: 1_000_000,
        endAt: 1_060_000,
        duration: 60_000,
        name: fileName,
        halfWidthName: fileName,
        isRecording: false,
        recordingStatus: 'completed',
        endReason: null,
        dropLogFileId: null,
        ...fields,
    });
    const videoFile = await dataSource.getRepository(VideoFile).save({
        parentDirectoryName: 'recorded',
        filePath: `${fileName}.ts`,
        type: 'ts',
        name: `${fileName}.ts`,
        size: 1000,
        isExternalFile: false,
        duration: null,
        startTime: null,
        startAt: null,
        videoCodec: 'mpeg2video',
        audioCodec: null,
        width: 1920,
        height: 1080,
        bitRate: null,
        analyzedAt: null,
        recordedId: recorded.id,
    });
    return { recordedId: recorded.id, videoFileId: videoFile.id };
};

test('DLNA 公開対象は録画完了・部分録画・旧 null だけで、録画中・失敗・実ファイル無しの取り違えを含まない', async () => {
    const { dataSource, db } = await openDb();
    try {
        const completed = await addRecorded(dataSource, { startAt: 3000, name: '完了' }, 'completed');
        const partial = await addRecorded(dataSource, { startAt: 2000, name: '部分', recordingStatus: 'partial' }, 'partial');
        const legacy = await addRecorded(dataSource, { startAt: 1500, name: '旧', recordingStatus: null }, 'legacy');
        const failed = await addRecorded(dataSource, { startAt: 4000, name: '失敗', recordingStatus: 'failed' }, 'failed');
        const recording = await addRecorded(dataSource, { startAt: 5000, name: '録画中', isRecording: true, recordingStatus: null }, 'recording');
        const canceled = await addRecorded(dataSource, { startAt: 6000, name: '取消', recordingStatus: 'canceled' }, 'canceled');

        const page = await db.findDlnaVideoFilePage({}, 0, 100);
        assert.deepEqual(page.map(row => row.videoFileId), [completed.videoFileId, partial.videoFileId, legacy.videoFileId]);
        assert.equal(await db.countDlnaVideoFiles({}), 3);
        assert.equal(page[0].durationMs, 60_000);
        assert.equal(page[0].channelName, 'テレビA');
        assert.equal(page[0].width, 1920);

        assert.equal(await db.findDlnaVideoFile(failed.videoFileId), null);
        assert.equal(await db.findDlnaVideoFile(recording.videoFileId), null);
        assert.equal(await db.findDlnaVideoFile(canceled.videoFileId), null);
        assert.equal((await db.findDlnaVideoFile(completed.videoFileId)).name, '完了');
        assert.equal(await db.findDlnaVideoFile(999999), null);
    } finally {
        await dataSource.destroy();
    }
});

test('外部登録したファイルは一覧・件数・局・サムネイル・実体配信に出さない', async () => {
    const { dataSource, db } = await openDb();
    try {
        const ext = await addRecorded(dataSource, {}, 'external-only');
        await dataSource.getRepository(VideoFile).update(ext.videoFileId, { isExternalFile: true });
        const thumb = await dataSource.getRepository(Thumbnail).save({ filePath:'hidden.jpg', variant:'poster', format:'jpeg', recordedId:ext.recordedId });
        assert.deepEqual(await db.findDlnaVideoFilePage({}, 0, 10), []);
        assert.equal(await db.countDlnaVideoFiles({}), 0);
        assert.equal(await db.findDlnaVideoFile(ext.videoFileId), null);
        assert.equal(await db.countDlnaChannelFolders(), 0);
        assert.equal(await db.findDlnaThumbnail(thumb.id), null);
    } finally { await dataSource.destroy(); }
});

test('シリーズ別・局別のフォルダは公開対象の録画だけを数え、タイトル・局 ID 順に並ぶ', async () => {
    const { dataSource, db } = await openDb();
    try {
        const seriesRepo = dataSource.getRepository(Series);
        const linkRepo = dataSource.getRepository(RecordedSeriesLink);
        const now = 1;
        const seriesB = await seriesRepo.save({ title: 'B シリーズ', normalizedTitle: 'b', mediaType: 'tv', createdAt: now, updatedAt: now });
        const seriesA = await seriesRepo.save({ title: 'A シリーズ', normalizedTitle: 'a', mediaType: 'tv', createdAt: now, updatedAt: now });
        const seriesFailed = await seriesRepo.save({ title: '失敗だけ', normalizedTitle: 'f', mediaType: 'tv', createdAt: now, updatedAt: now });

        const r1 = await addRecorded(dataSource, { startAt: 1000, channelId: 2000, channelName: '局X' }, 'r1');
        const r2 = await addRecorded(dataSource, { startAt: 2000, channelId: 2000, channelName: '局X' }, 'r2');
        const r3 = await addRecorded(dataSource, { startAt: 3000, channelId: 1000, channelName: null }, 'r3');
        const rFailed = await addRecorded(dataSource, { startAt: 4000, channelId: 3000, recordingStatus: 'failed' }, 'rf');

        for (const [recorded, series] of [[r1, seriesB], [r2, seriesB], [r3, seriesA], [rFailed, seriesFailed]]) {
            await linkRepo.save({ recordedId: recorded.recordedId, seriesId: series.id, channelId: 1000, airType: 'first', matchMethod: 'title', confidence: 1, manualLock: false, createdAt: now, updatedAt: now });
        }

        const seriesPage = await db.findDlnaSeriesFolderPage(0, 10);
        assert.deepEqual(seriesPage.map(row => row.title), ['A シリーズ', 'B シリーズ']);
        assert.deepEqual(seriesPage.map(row => row.count), [1, 2]);
        assert.equal(await db.countDlnaSeriesFolders(), 2);
        assert.equal(await db.findDlnaSeriesFolderTitle(seriesFailed.id), null);
        assert.equal(await db.findDlnaSeriesFolderTitle(seriesB.id), 'B シリーズ');
        assert.equal((await db.findDlnaVideoFilePage({ seriesId: seriesB.id }, 0, 10)).length, 2);

        const channelPage = await db.findDlnaChannelFolderPage(0, 10);
        assert.deepEqual(channelPage.map(row => row.channelId), [1000, 2000]);
        assert.equal(channelPage[1].count, 2);
        assert.equal(channelPage[1].name, '局X');
        // channel 1000 の録画は channelName を null で作っているので名前は無い
        assert.equal(channelPage[0].name, null);
        assert.equal(await db.countDlnaChannelFolders(), 2);
        assert.equal(await db.findDlnaChannelFolderName(3000), undefined);
        assert.equal(await db.findDlnaChannelFolderName(2000), '局X');
        assert.equal((await db.findDlnaVideoFilePage({ channelId: 2000 }, 0, 10)).length, 2);
        assert.equal(await db.countDlnaVideoFiles({ channelId: 3000 }), 0);
    } finally {
        await dataSource.destroy();
    }
});

test('サムネイルは録画の poster を優先し、公開対象の録画に属するものだけ返す', async () => {
    const { dataSource, db } = await openDb();
    try {
        const ok = await addRecorded(dataSource, { startAt: 1000 }, 'thumb-ok');
        const bad = await addRecorded(dataSource, { startAt: 2000, recordingStatus: 'failed' }, 'thumb-bad');
        const thumbRepo = dataSource.getRepository(Thumbnail);
        const wide = await thumbRepo.save({ filePath: 'wide.jpg', variant: 'wide', format: 'jpeg', recordedId: ok.recordedId });
        const poster = await thumbRepo.save({ filePath: 'poster.jpg', variant: 'poster', format: 'webp', recordedId: ok.recordedId });
        const newerWide = await thumbRepo.save({ filePath: 'wide2.jpg', variant: 'wide', format: 'jpeg', recordedId: ok.recordedId });
        const badThumb = await thumbRepo.save({ filePath: 'bad.jpg', variant: 'poster', format: 'jpeg', recordedId: bad.recordedId });

        const row = (await db.findDlnaVideoFilePage({}, 0, 10))[0];
        assert.equal(row.thumbnailId, poster.id);
        assert.notEqual(row.thumbnailId, wide.id);
        assert.notEqual(row.thumbnailId, newerWide.id);

        assert.deepEqual(await db.findDlnaThumbnail(poster.id), { filePath: 'poster.jpg', format: 'webp' });
        assert.equal(await db.findDlnaThumbnail(badThumb.id), null);
        assert.equal(await db.findDlnaThumbnail(424242), null);
    } finally {
        await dataSource.destroy();
    }
});

test('件数の多い階層も DB のページングで全件を重複なく辿れる (250 件 + 対象外 3 件, Browse 200 件ずつ)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dlna-paging-'));
    const { dataSource, db } = await openDb();
    try {
        const total = 250;
        for (let i = 1; i <= total; i++) {
            await addRecorded(dataSource, { startAt: 10_000 + i * 1000, name: `番組 ${i}`, channelId: i % 2 === 0 ? 1000 : 1001 }, `p${i}`);
            fs.writeFileSync(path.join(dir, `p${i}.ts`), 'x');
        }
        await addRecorded(dataSource, { startAt: 1, recordingStatus: 'failed' }, 'excluded-failed');
        await addRecorded(dataSource, { startAt: 2, isRecording: true, recordingStatus: null }, 'excluded-recording');

        const videoUtil = { getParentDirPath: name => (name === 'recorded' ? dir : null) };
        const config = { getConfig: () => ({ recorded: [{ name: 'recorded', path: dir }], thumbnailStorageRoot: '', thumbnail: dir }) };
        const library = new DlnaLibrary(db, videoUtil, config);
        const directory = new DlnaContentDirectory(library);

        const seen = [];
        let start = 0;
        let totalMatches = null;
        for (;;) {
            const page = await directory.browse({ objectId: 'all', browseFlag: 'BrowseDirectChildren', startingIndex: start, requestedCount: 200, baseUrl: BASE });
            totalMatches = page.totalMatches;
            const ids = [...page.result.matchAll(/<item id="(\d+)"/g)].map(match => Number(match[1]));
            seen.push(...ids);
            if (page.numberReturned === 0) break;
            start += page.numberReturned;
        }

        assert.equal(totalMatches, total);
        assert.equal(seen.length, total);
        assert.equal(new Set(seen).size, total, '重複が無い');
        // 新しい順
        const first = await directory.browse({ objectId: 'all', browseFlag: 'BrowseDirectChildren', startingIndex: 0, requestedCount: 1, baseUrl: BASE });
        assert.match(first.result, /<dc:title>番組 250<\/dc:title>/);

        const series = await directory.browse({ objectId: 'channel', browseFlag: 'BrowseDirectChildren', startingIndex: 0, requestedCount: 0, baseUrl: BASE });
        // 局は 1000 と 1001 の 2 つ (番組は偶数で 1000、奇数で 1001)
        assert.equal(series.numberReturned, 2);
        const channelItems = await directory.browse({ objectId: 'channel-1000', browseFlag: 'BrowseDirectChildren', startingIndex: 0, requestedCount: 0, baseUrl: BASE });
        assert.equal(channelItems.totalMatches, 125);
        assert.equal(channelItems.numberReturned, 125);
    } finally {
        await dataSource.destroy();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
