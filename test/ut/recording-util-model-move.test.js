'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const RecordingUtilModel = require('../../dist/model/operator/recording/RecordingUtilModel').default;
const Reserve = require('../../dist/db/entities/Reserve').default;

const makeTmpDir = async () => fs.mkdtemp(path.join(os.tmpdir(), 'epgstation-recording-move-'));

function createModel(sourcePath, destinationPath, updateFilePath) {
    const logger = {
        getLogger: () => ({
            system: { info() {}, debug() {}, error() {}, warn() {} },
        }),
    };
    const configuration = { getConfig: () => ({ recordedTmp: path.dirname(sourcePath), recorded: [] }) };
    let row = { id: 1, recordedId: 1, parentDirectoryName: 'tmp', filePath: path.basename(sourcePath) };
    const model = new RecordingUtilModel(
        logger,
        configuration,
        {},
        {},
        {},
        {
            findId: async () => ({ ...row }),
            findAll: async () => [{ ...row }],
            updateFilePath: async update => {
                await updateFilePath(update);
                row = { ...row, parentDirectoryName: update.parentDirectoryName, filePath: update.filePath };
            },
        },
        { getFullFilePathFromId: async () => sourcePath },
    );
    model.getRecPath = async () => ({
        fullPath: destinationPath,
        parendDir: { name: 'recorded' },
        subDir: '',
        fileName: path.basename(destinationPath),
    });
    return model;
}

test('一時録画はDBパス更新が完了するまで元パスを残す', async () => {
    const dir = await makeTmpDir();
    try {
        const source = path.join(dir, 'source.ts');
        const destination = path.join(dir, 'recorded', 'destination.ts');
        await fs.mkdir(path.dirname(destination));
        await fs.writeFile(source, 'recorded-data');
        let sourceWasPresentDuringUpdate = false;
        const model = createModel(source, destination, async () => {
            sourceWasPresentDuringUpdate = (await fs.readFile(source, 'utf-8')) === 'recorded-data';
            assert.equal(await fs.readFile(destination, 'utf-8'), 'recorded-data');
        });

        await model.movingFromTmp({}, 1);

        assert.equal(sourceWasPresentDuringUpdate, true);
        await assert.rejects(() => fs.access(source));
        assert.equal(await fs.readFile(destination, 'utf-8'), 'recorded-data');
    } finally {
        await fs.rm(dir, { recursive: true, force: true });
    }
});

test('DBパス更新に失敗しても元録画とコピー先を保持する', async () => {
    const dir = await makeTmpDir();
    try {
        const source = path.join(dir, 'source.ts');
        const destination = path.join(dir, 'recorded', 'destination.ts');
        await fs.mkdir(path.dirname(destination));
        await fs.writeFile(source, 'recorded-data');
        const model = createModel(source, destination, async () => {
            throw new Error('database unavailable');
        });

        await assert.rejects(() => model.movingFromTmp({}, 1), /database unavailable/);

        assert.equal(await fs.readFile(source, 'utf-8'), 'recorded-data');
        assert.equal(await fs.readFile(destination, 'utf-8'), 'recorded-data');
    } finally {
        await fs.rm(dir, { recursive: true, force: true });
    }
});

test('並行する同名予約は書込み開始前に排他的なファイル名を確保する', async t => {
    const dir = await makeTmpDir();
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const model = createModel(path.join(dir, 'source.ts'), path.join(dir, 'unused.ts'), async () => {});
    const reservation = Object.assign(new Reserve(), {
        id: 1,
        name: 'same-recording',
        channelId: 1,
        channelType: 'GR',
        channel: 'test',
        isTimeSpecified: false,
        startAt: Date.now(),
    });
    model.getRecPath = RecordingUtilModel.prototype.getRecPath.bind(model);
    model.config = { recordedTmp: dir, recorded: [], recordedFormat: '%TITLE%', recordedFileExtension: '.ts' };
    model.executeManagementModel = {
        getExecution: async () => 1,
        unLockExecution: () => {},
    };
    model.channelDB = { findId: async () => null };
    const paths = await Promise.all([
        model.getRecPath(reservation, true, true),
        model.getRecPath(reservation, true, true),
    ]);
    assert.notEqual(paths[0], paths[1]);
    assert.equal((await fs.stat(paths[0].fullPath)).size, 0);
    assert.equal((await fs.stat(paths[1].fullPath)).size, 0);
});
