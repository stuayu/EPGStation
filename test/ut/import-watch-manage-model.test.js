'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const ImportWatchManageModel = require('../../dist/model/operator/recorded/ImportWatchManageModel').default;
const { getImportProgramId } = require('../../dist/util/ImportDuplicateMatcher');

const logger = { getLogger: () => ({ system: { info: () => {}, warn: () => {}, error: () => {} } }) };
const mkTmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'epgs18-watch-'));

function tsInfo(override = {}) {
    return {
        networkId: null,
        transportStreamId: null,
        serviceId: null,
        serviceType: null,
        serviceName: null,
        serviceProviderName: null,
        networkName: null,
        eventId: null,
        eventName: null,
        eventDescription: null,
        eventExtended: null,
        eventStartAt: null,
        eventDuration: null,
        genres: [],
        videoType: null,
        videoResolution: null,
        videoStreamContent: null,
        videoComponentType: null,
        audioSamplingRate: null,
        audioComponentType: null,
        videoStreamType: null,
        videoPid: null,
        audioStreamType: null,
        audioPid: null,
        firstTdtAt: null,
        bitSections: [],
        ...override,
    };
}

function build({
    dir,
    duplicateCandidates = [],
    analyzedTsInfo,
    registeredFiles = [],
    importExternal,
    configOverride = {},
    analyze,
}) {
    const channel = { id: 1, name: 'TOKYOMX', halfWidthName: 'TOKYOMX', serviceId: 2 };
    const config = {
        importDirs: [{ name: 'edcb', path: dir }],
        importDefaultMode: 'register',
        ...configOverride,
    };
    return {
        model: new ImportWatchManageModel(
            logger,
            { getConfig: () => config },
            {
                findAll: async () => [channel],
                findNetworkIdAndServiceId: async () => channel,
            },
            { findDuplicateCandidates: async () => duplicateCandidates },
            { importExternalRecordedFiles: importExternal },
            { analyze: analyze ?? (async () => analyzedTsInfo) },
            { findAll: async () => registeredFiles, findExternal: async () => [] },
            { getFullFilePathFromVideoFile: video => path.join(dir, video.filePath) },
        ),
        channel,
    };
}

// 書き込み中のファイルは取り込まない (更新から 30 秒未満)。テストでは更新時刻を過去へ戻す
function makeOld(file) {
    const past = new Date(Date.now() - 10 * 60 * 1000);
    fs.utimesSync(file, past, past);
}

function candidate(filePath) {
    return { filePath, fileName: path.basename(filePath), programTxtPath: null, errPath: null };
}

test('監視はファイル名や program.txt で局を先に推定し expectedServiceId を TS 解析へ渡す', async () => {
    const dir = mkTmpDir();
    const file = path.join(dir, 'sample.ts');
    const programTxt = `${file}.program.txt`;
    fs.writeFileSync(file, 'x');
    fs.writeFileSync(programTxt, '番組名: 番組A\nチャンネル: TOKYOMX\n');
    let analyzeOption;
    const { model, channel } = build({
        dir,
        analyzedTsInfo: tsInfo({ eventName: '番組A', eventStartAt: 1800000000000 }),
        analyze: async (_filePath, option) => {
            analyzeOption = option;

            return tsInfo({ eventName: '番組A', eventStartAt: 1800000000000 });
        },
        importExternal: async () => [{ imported: true }],
    });

    await model.importCandidate({ ...candidate(file), programTxtPath: programTxt }, [channel]);

    assert.deepEqual(analyzeOption, { expectedServiceId: 2 });
});

test('監視は TS の強い一致を既存番組への add として共通取り込み処理へ渡す', async () => {
    const dir = mkTmpDir();
    const file = path.join(dir, 'sample.ts');
    fs.writeFileSync(file, 'x');
    const analyzed = tsInfo({
        networkId: 1,
        serviceId: 2,
        eventId: 3,
        serviceName: 'TOKYOMX',
        eventName: '番組Ａ',
        eventStartAt: 1800000000000,
    });
    let options;
    const { model, channel } = build({
        dir,
        analyzedTsInfo: analyzed,
        duplicateCandidates: [
            {
                id: 42,
                channelId: 1,
                startAt: analyzed.eventStartAt,
                name: '番組A',
                programId: getImportProgramId(analyzed),
            },
        ],
        importExternal: async value => {
            options = value[0];
            return [{ imported: true }];
        },
    });

    await model.importCandidate(candidate(file), [channel]);

    assert.equal(options.duplicateAction, 'add');
    assert.equal(options.duplicateRecordedId, 42);
});

test('監視は弱い重複候補を skip し、取り込み処理を呼ばない', async () => {
    const dir = mkTmpDir();
    const file = path.join(dir, 'sample.ts');
    fs.writeFileSync(file, 'x');
    let called = false;
    const { model, channel } = build({
        dir,
        analyzedTsInfo: tsInfo({ serviceName: 'TOKYOMX', eventStartAt: 1800000000000 }),
        duplicateCandidates: [{ id: 42, channelId: 1, startAt: 1800000000000, name: '別番組', programId: null }],
        importExternal: async () => ((called = true), []),
    });

    await model.importCandidate(candidate(file), [channel]);

    assert.equal(called, false);
});

test('監視は登録済みパスを番組推定なしで skip する', async () => {
    const dir = mkTmpDir();
    const file = path.join(dir, 'sample.mp4');
    fs.writeFileSync(file, 'x');
    let called = false;
    const { model, channel } = build({
        dir,
        analyzedTsInfo: null,
        duplicateCandidates: [],
        registeredFiles: [{ filePath: 'sample.mp4' }],
        importExternal: async () => ((called = true), []),
    });

    await model.importCandidate(candidate(file), [channel], new Set([file]));

    assert.equal(called, false);
});

test('監視は取り込み結果の error を seen に入れず、最大 3 回まで再試行する', async () => {
    const dir = mkTmpDir();
    const file = path.join(dir, 'sample.ts');
    fs.writeFileSync(file, 'x');
    makeOld(file);
    const realFile = fs.realpathSync(file);
    let importCount = 0;
    const { model } = build({
        dir,
        analyzedTsInfo: tsInfo({ serviceName: 'TOKYOMX', eventStartAt: 1800000000000 }),
        importExternal: async () => {
            importCount++;

            return [{ imported: false, error: 'temporary failure' }];
        },
    });
    model.saveSeen = async () => {};

    await model.tick();
    assert.equal(model.seen.has(file), false);
    await model.tick();
    await model.tick();
    assert.equal(importCount, 3);
    assert.equal(model.seen.has(file), false);

    await model.tick();
    assert.equal(importCount, 3);
    assert.equal(model.seen.has(realFile), true);
});

test('監視は未処理候補が無い tick では登録済みパス索引を作らない', async () => {
    const dir = mkTmpDir();
    const file = path.join(dir, 'sample.ts');
    fs.writeFileSync(file, 'x');
    makeOld(file);
    const realFile = fs.realpathSync(file);
    let findAllCount = 0;
    const { model } = build({
        dir,
        registeredFiles: [],
        analyzedTsInfo: null,
        importExternal: async () => [{ imported: true }],
    });
    model.videoFileDB.findAll = async () => {
        findAllCount++;

        return [];
    };
    model.seen = new Set([realFile]);
    model.saveSeen = async () => {};

    await model.tick();

    assert.equal(findAllCount, 0);
});

test('監視の move は録画ディレクトリを parentDirectoryName に渡し、register は取り込み元を渡す', async () => {
    const dir = mkTmpDir();
    const file = path.join(dir, 'sample.ts');
    fs.writeFileSync(file, 'x');
    const parentDirectoryNames = [];
    const { model, channel } = build({
        dir,
        analyzedTsInfo: tsInfo({ serviceName: 'TOKYOMX', eventStartAt: 1800000000000 }),
        configOverride: {
            importDefaultMode: 'move',
            recorded: [{ name: 'recorded', path: mkTmpDir() }],
        },
        importExternal: async items => {
            parentDirectoryNames.push(items[0].parentDirectoryName);

            return [{ imported: true }];
        },
    });

    await model.importCandidate(candidate(file), [channel]);
    const registerFile = path.join(dir, 'register.ts');
    fs.writeFileSync(registerFile, 'x');
    const register = build({
        dir,
        analyzedTsInfo: tsInfo({ serviceName: 'TOKYOMX', eventStartAt: 1800000000000 }),
        importExternal: async items => {
            parentDirectoryNames.push(items[0].parentDirectoryName);

            return [{ imported: true }];
        },
    });
    await register.model.importCandidate(candidate(registerFile), [register.channel]);

    assert.deepEqual(parentDirectoryNames, ['recorded', 'edcb']);
});

test('監視は、更新から 30 秒に満たない (書き込み中の) ファイルを取り込まず、落ち着いたら取り込む', async () => {
    const dir = mkTmpDir();
    const file = path.join(dir, 'sample.ts');
    fs.writeFileSync(file, 'x');
    let importCount = 0;
    const { model } = build({
        dir,
        analyzedTsInfo: tsInfo({ serviceName: 'TOKYOMX', eventStartAt: 1800000000000 }),
        importExternal: async () => {
            importCount++;

            return [{ imported: true }];
        },
    });
    model.saveSeen = async () => {};

    await model.tick();
    assert.equal(importCount, 0);
    assert.equal(model.seen.size, 0);

    makeOld(file);
    await model.tick();
    assert.equal(importCount, 1);
});

// --- 追跡中の外部ファイルの整理 (reconcile) ---

function buildReconcile({ dir, externals, configOverride = {} }) {
    const updates = [];
    const deleted = [];
    const { model } = build({
        dir,
        analyzedTsInfo: null,
        importExternal: async () => [{ imported: false }],
        configOverride,
    });
    model.videoFileDB.findExternal = async () => externals;
    model.videoFileDB.updateImportStatus = async (id, status, at) => updates.push({ id, status, at });
    model.recordedManage.deleteVideoFile = async id => deleted.push(id);
    model.saveSeen = async () => {};

    return { model, updates, deleted };
}

const external = (id, filePath, overrides = {}) => ({
    id,
    parentDirectoryName: 'edcb',
    filePath,
    isExternalFile: true,
    importStatus: null,
    importStatusAt: null,
    ...overrides,
});

test('整理: 元ファイルが無くなったら「ファイルなし」の印を付け、戻ったら外す', async () => {
    const dir = mkTmpDir();
    fs.writeFileSync(path.join(dir, 'alive.ts'), 'x');
    const externals = [external(1, 'alive.ts'), external(2, 'gone.ts'), external(3, 'back.ts', { importStatus: 'missing', importStatusAt: 1 })];
    fs.writeFileSync(path.join(dir, 'back.ts'), 'x');
    const { model, updates, deleted } = buildReconcile({ dir, externals });

    await model.tick();

    assert.deepEqual(
        updates.map(u => [u.id, u.status]),
        [
            [2, 'missing'],
            [3, null],
        ],
    );
    assert.equal(deleted.length, 0);
    const status = await model.getStatus();
    assert.equal(status.lastScanMarkedMissing, 1);
    assert.equal(status.lastScanRestored, 1);
    assert.equal(status.dirs[0].accessible, true);
});

test('整理: フォルダーへアクセスできない (切断) 間は、ファイルなしの印も付けない', async () => {
    const dir = path.join(mkTmpDir(), 'not-mounted');
    const { model, updates } = buildReconcile({ dir, externals: [external(1, 'a.ts'), external(2, 'b.ts')] });

    await model.tick();

    assert.equal(updates.length, 0);
    assert.equal((await model.getStatus()).dirs[0].accessible, false);
});

test('整理: 削除設定は、印を付けてから猶予が過ぎたものだけ登録を削除し、seen からも外す', async () => {
    const dir = mkTmpDir();
    fs.writeFileSync(path.join(dir, 'keep.ts'), 'x');
    const longAgo = Date.now() - 2 * 3600 * 1000;
    const externals = [
        external(1, 'keep.ts'),
        external(2, 'gone-old.ts', { importStatus: 'missing', importStatusAt: longAgo }),
        external(3, 'gone-new.ts', { importStatus: 'missing', importStatusAt: Date.now() - 60 * 1000 }),
    ];
    const { model, updates, deleted } = buildReconcile({
        dir,
        externals,
        configOverride: { importWatchOnMissing: 'delete', importWatchMissingGraceSec: 3600 },
    });
    model.seen = new Set([path.join(dir, 'gone-old.ts'), path.join(dir, 'gone-new.ts')]);

    await model.tick();

    assert.deepEqual(deleted, [2]);
    assert.equal(updates.length, 0);
    assert.equal(model.seen.has(path.join(dir, 'gone-old.ts')), false);
    assert.equal(model.seen.has(path.join(dir, 'gone-new.ts')), true);
});

test('整理: 設定から外したフォルダーの登録は、keep なら印を付けて残し、delete なら猶予の後に削除する', async () => {
    const dir = mkTmpDir();
    const externals = [external(1, 'a.ts', { parentDirectoryName: 'removed' }), external(2, 'b.ts', { parentDirectoryName: 'removed', importStatus: 'detached', importStatusAt: Date.now() - 2 * 3600 * 1000 })];

    const keep = buildReconcile({ dir, externals });
    await keep.model.tick();
    assert.deepEqual(keep.updates.map(u => [u.id, u.status]), [[1, 'detached']]);
    assert.equal(keep.deleted.length, 0);

    const del = buildReconcile({ dir, externals, configOverride: { importWatchOnDirRemoved: 'delete', importWatchMissingGraceSec: 3600 } });
    await del.model.tick();
    assert.deepEqual(del.updates.map(u => [u.id, u.status]), [[1, 'detached']]);
    assert.deepEqual(del.deleted, [2]);
});

test('整理: 削除に失敗した (プロテクトなど) ときは、そのまま残して続ける', async () => {
    const dir = mkTmpDir();
    const longAgo = Date.now() - 2 * 3600 * 1000;
    const externals = [external(1, 'a.ts', { importStatus: 'missing', importStatusAt: longAgo }), external(2, 'b.ts', { importStatus: 'missing', importStatusAt: longAgo })];
    const { model, deleted } = buildReconcile({ dir, externals, configOverride: { importWatchOnMissing: 'delete', importWatchMissingGraceSec: 3600 } });
    model.recordedManage.deleteVideoFile = async id => {
        if (id === 1) throw new Error('RecordedIsProtected');
        deleted.push(id);
    };

    await model.tick();

    assert.deepEqual(deleted, [2]);
});

test('状態: 自動監視が無効でも手動の再走査ができ、フォルダー未設定ならエラーにする', async () => {
    const dir = mkTmpDir();
    const { model } = buildReconcile({ dir, externals: [], configOverride: { importWatch: false } });
    assert.equal(await model.scanNow(), true);
    const status = await model.getStatus();
    assert.equal(status.enabled, false);
    assert.equal(status.dirs.length, 1);

    const none = buildReconcile({ dir, externals: [], configOverride: { importDirs: [] } });
    await assert.rejects(() => none.model.scanNow(), /ImportDirsAreNotConfigured/);
});

test('変更通知: realtime が有効なフォルダーだけ fs.watch を張り、無効・フォルダー切断・stop で閉じる', async () => {
    const dir = mkTmpDir();
    const { model } = buildReconcile({ dir, externals: [], configOverride: { importWatch: true } });
    await model.tick();
    assert.equal((await model.getStatus()).dirs[0].watching, true);

    // 通知は 1 つのフォルダーに 1 本だけ。設定で realtime を切れば閉じる
    await model.tick();
    assert.equal(model.watchers.size, 1);
    model.configuration.getConfig = () => ({ importDirs: [{ name: 'edcb', path: dir }], importWatch: true, importWatchRealtime: false });
    await model.tick();
    assert.equal(model.watchers.size, 0);

    model.configuration.getConfig = () => ({ importDirs: [{ name: 'edcb', path: dir }], importWatch: true });
    await model.tick();
    assert.equal(model.watchers.size, 1);
    model.stop();
    assert.equal(model.watchers.size, 0);
});

test('変更通知: 動画以外のファイルの変更は無視し、動画の変更は 1 回にまとめて走査する', async () => {
    const dir = mkTmpDir();
    const { model } = buildReconcile({ dir, externals: [], configOverride: { importWatch: true } });
    model.stopped = false;
    model.onFileEvent('edcb', 'cover.jpg');
    assert.equal(model.eventTimer, null);
    model.onFileEvent('edcb', 'a.ts');
    const first = model.eventTimer;
    assert.notEqual(first, null);
    model.onFileEvent('edcb', 'b.ts');
    assert.equal(model.eventTimer, first);
    clearTimeout(model.eventTimer);
    model.eventTimer = null;
    model.stop();
});

test('定期走査: 最後のフォルダーを外しても走査し、その録画へ「設定から外れた」の印を付ける。無効なあいだは何もしない', async () => {
    const dir = mkTmpDir();
    const { model, updates } = buildReconcile({
        dir,
        externals: [external(1, 'a.ts')],
        configOverride: { importWatch: true, importDirs: [] },
    });
    model.stopped = false;
    await model.runScheduled();
    assert.deepEqual(updates.map(u => [u.id, u.status]), [[1, 'detached']]);
    model.stop();

    const disabled = buildReconcile({ dir, externals: [external(1, 'a.ts')], configOverride: { importWatch: false, importDirs: [] } });
    disabled.model.stopped = false;
    await disabled.model.runScheduled();
    assert.equal(disabled.updates.length, 0);
    disabled.model.stop();
});
