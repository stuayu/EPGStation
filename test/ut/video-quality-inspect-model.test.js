'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const VideoQualityInspectModel = require('../../dist/model/video/VideoQualityInspectModel').default;

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'epgs-qi-'));
fs.mkdirSync(path.join(root, 'rec'));
fs.writeFileSync(path.join(root, 'rec', 'a.ts'), Buffer.alloc(10));
process.on('exit', () => fs.rmSync(root, { recursive: true, force: true }));

// 保存先名 → 実ディレクトリ。'gone' は設定から外れた保存先 (null)
const videoUtilWith = detailed => ({
    getFullFilePathFromVideoFile: vf =>
        vf.parentDirectoryName === 'gone' ? null : path.join(root, vf.parentDirectoryName, vf.filePath),
    getDetailedInfo: async () => {
        if (detailed instanceof Error) throw detailed;
        return detailed;
    },
});
const candidate = (filePath, extra = {}) => ({
    videoFileId: 1,
    recordedId: 101,
    parentDirectoryName: 'rec',
    filePath,
    type: 'ts',
    size: 10,
    recordedStartAt: 0,
    recordedEndAt: 60000,
    ...extra,
});
const goodInfo = {
    duration: 30,
    size: 10,
    bitRate: 0,
    formatName: 'mpegts',
    startTime: 0,
    videoCodec: 'h264',
    audioCodec: 'aac',
    width: 1920,
    height: 1080,
};

test('stat: 存在するファイルはサイズと更新時刻 (整数) を返す', async () => {
    const model = new VideoQualityInspectModel(videoUtilWith(goodInfo));
    const s = await model.stat(candidate('a.ts'));
    assert.equal(s.kind, 'ok');
    assert.equal(s.size, 10);
    assert.equal(Number.isInteger(s.mtimeMs), true);
    assert.equal(s.path, path.join(root, 'rec', 'a.ts'));
});

test('stat: 保存先は見えるがファイルが無いときは missing (削除扱いの判定はしない)', async () => {
    const model = new VideoQualityInspectModel(videoUtilWith(goodInfo));
    assert.equal((await model.stat(candidate('none.ts'))).kind, 'missing');
});

test('stat: 保存先のディレクトリが無い・設定から外れたときは offline', async () => {
    const model = new VideoQualityInspectModel(videoUtilWith(goodInfo));
    assert.equal((await model.stat(candidate('nodir/a.ts'))).kind, 'offline');
    assert.equal((await model.stat(candidate('a.ts', { parentDirectoryName: 'gone' }))).kind, 'offline');
});

test('inspect: ffprobe の結果から検査の材料を作る (判定はしない・範囲は未検査 null)', async () => {
    const model = new VideoQualityInspectModel(videoUtilWith(goodInfo));
    const out = await model.inspect(candidate('a.ts'), { path: 'p', size: 10, mtimeMs: 1 }, 30000);
    assert.equal(out.kind, 'inspected');
    assert.deepEqual(out.inspection, {
        fileExists: true,
        containerParsed: true,
        hasVideoOrAudio: true,
        durationPlausible: true,
        inspectedRangeClean: null,
    });
    assert.equal(out.summary.durationMs, 30000);
    assert.equal(out.summary.videoCodec, 'h264');
    assert.equal(out.summary.sizeMatchesDb, true);
});

test('inspect: TS は録画予定の 8 割に届かない長さなら durationPlausible は false (途中切れ)', async () => {
    const model = new VideoQualityInspectModel(videoUtilWith(goodInfo));
    const out = await model.inspect(candidate('a.ts'), { path: 'p', size: 10, mtimeMs: 1 }, 60000);
    assert.equal(out.inspection.durationPlausible, false);
});

test('inspect: エンコード済み (encoded) は CM 削除などで短くなるので長さで否定しない', async () => {
    const model = new VideoQualityInspectModel(videoUtilWith(goodInfo));
    const out = await model.inspect(candidate('a.ts', { type: 'encoded' }), { path: 'p', size: 10, mtimeMs: 1 }, 60000);
    assert.equal(out.inspection.durationPlausible, true);
});

test('inspect: コンテナ名が無い・映像音声の無いファイルは否定 (containerParsed / hasVideoOrAudio)', async () => {
    const model = new VideoQualityInspectModel(
        videoUtilWith({ ...goodInfo, formatName: null, videoCodec: null, audioCodec: null }),
    );
    const out = await model.inspect(candidate('a.ts'), { path: 'p', size: 10, mtimeMs: 1 }, null);
    assert.equal(out.inspection.containerParsed, false);
    assert.equal(out.inspection.hasVideoOrAudio, false);
});

test('inspect: DB のサイズと違えば sizeMatchesDb は false (結果は記録し、判定は呼び出し側)', async () => {
    const model = new VideoQualityInspectModel(videoUtilWith(goodInfo));
    const out = await model.inspect(candidate('a.ts', { size: 999 }), { path: 'p', size: 10, mtimeMs: 1 }, null);
    assert.equal(out.kind, 'inspected');
    assert.equal(out.summary.sizeMatchesDb, false);
});

test('inspect: ffprobe の時間切れは transient-failed (timeout)、それ以外の失敗は analysis-failed (ffprobe-error)', async () => {
    const timeout = Object.assign(new Error('ffprobe timed out after 1000 ms'), { name: 'FfprobeTimeoutError' });
    const timedOut = await new VideoQualityInspectModel(videoUtilWith(timeout)).inspect(
        candidate('a.ts'),
        { path: 'p', size: 10, mtimeMs: 1 },
        null,
    );
    assert.deepEqual(timedOut, { kind: 'transient-failed', reason: 'timeout' });
    const broken = await new VideoQualityInspectModel(videoUtilWith(new SyntaxError('Unexpected token'))).inspect(
        candidate('a.ts'),
        { path: 'p', size: 10, mtimeMs: 1 },
        null,
    );
    assert.deepEqual(broken, { kind: 'analysis-failed', reason: 'ffprobe-error' });
});
