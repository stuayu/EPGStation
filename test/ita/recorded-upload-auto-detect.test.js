'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const RecordedManageModel = require('../../dist/model/operator/recorded/RecordedManageModel').default;
const { mpegCrc32 } = require('../../dist/util/TsServiceFilter');

const mkTmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'epgs-upload-auto-'));
const noopLogger = { system: { info: () => {}, warn: () => {}, error: () => {} } };
const logger = { getLogger: () => noopLogger };

const tsPacket = (pid, payload) => {
    const packet = Buffer.alloc(188, 0xff);
    packet[0] = 0x47;
    packet[1] = 0x40 | ((pid >> 8) & 0x1f);
    packet[2] = pid & 0xff;
    packet[3] = 0x10;
    Buffer.from([0, ...payload]).copy(packet, 4);
    return packet;
};

const withCrc = body => {
    const section = Buffer.concat([body, Buffer.alloc(4)]);
    section.writeUInt32BE(mpegCrc32(section.subarray(0, -4)), section.length - 4);
    return section;
};

const serviceTs = serviceId => {
    const patBody = Buffer.from([0x00, 0xb0, 0x0d, 0x00, 0x01, 0xc1, 0x00, 0x00, serviceId >> 8, serviceId & 0xff, 0xe1, 0x00]);
    const pmtBody = Buffer.from([0x02, 0xb0, 0x12, serviceId >> 8, serviceId & 0xff, 0xc1, 0x00, 0x00, 0xe1, 0x10, 0xf0, 0x00, 0x02, 0xe1, 0x10, 0xf0, 0x00]);
    return Buffer.concat([
        tsPacket(0, withCrc(patBody)),
        tsPacket(0x100, withCrc(pmtBody)),
        ...Array.from({ length: 4 }, () => tsPacket(0x1fff, Buffer.alloc(20, 0xff))),
    ]);
};

/**
 * 放送 TS から取れた想定の解析結果
 */
function tsInfo(override) {
    return Object.assign(
        {
            networkId: 32416,
            transportStreamId: 32416,
            serviceId: 21504,
            serviceType: 1,
            serviceName: 'ＮＨＫ総合１・福島',
            serviceProviderName: null,
            networkName: null,
            eventId: 1,
            eventName: '被災地からの声',
            eventDescription: '概要',
            eventExtended: '詳細',
            eventStartAt: 1785544200000,
            eventDuration: 900,
            genres: [{ lv1: 0, lv2: 9 }],
            videoStreamType: null,
            videoPid: null,
            audioStreamType: null,
            audioPid: null,
            firstTdtAt: 1785544260000,
        },
        override,
    );
}

function buildModel(options) {
    const opt = options ?? {};
    const dir = opt.dir;
    const state = { inserted: [], insertedVideoFiles: [], deleted: [] };

    const recordedDB = {
        insertOnce: async recorded => {
            state.inserted.push(recorded);

            return 500;
        },
        findId: async id => (id === 500 ? { id: 500, thumbnails: [] } : (opt.existingRecorded ?? null)),
        updateChannel: async () => {},
        removeRecording: async () => {},
        deleteRecordedWithRelatedData: async () => {},
    };
    const videoFileDB = {
        insertOnce: async video => {
            state.insertedVideoFiles.push(video);

            return 900;
        },
        findAll: async () => [],
        deleteOnce: async () => {},
    };

    const model = new RecordedManageModel(
        logger,
        { getConfig: () => ({ recorded: [{ name: 'recorded', path: dir }] }) },
        recordedDB,
        opt.channelDB ?? {
            findId: async id =>
                id === 3241621504
                    ? { id: 3241621504, name: 'ＮＨＫ総合１・福島', halfWidthName: 'NHK総合1・福島' }
                    : null,
            findNetworkIdAndServiceId: async (networkId, serviceId) =>
                networkId === 32416 && serviceId === 21504
                    ? { id: 3241621504, name: 'ＮＨＫ総合１・福島', halfWidthName: 'NHK総合1・福島' }
                    : null,
        },
        videoFileDB,
        { deleteRecordedId: async () => {} },
        { findAll: async () => [], deleteOnce: async () => {} },
        { delete: async () => {} },
        { deleteByRecordedId: async () => {}, deleteByVideoFileId: async () => {} },
        { hasReserve: () => false, cancel: async () => {} },
        {
            emitCreateNewRecorded: () => {},
            emitAddUploadedVideoFile: () => {},
            emitAddVideoFile: () => {},
            emitDeleteRecorded: () => {},
        },
        {
            getInfo: async () => ({ duration: 120, size: 1, bitRate: 1 }),
            getFullFilePathFromId: async () => null,
            getFullFilePathFromVideoFile: video => (video.filePath === 'source.ts' ? path.join(dir, 'source.ts') : null),
            getParentDirPath: name => (name === 'recorded' ? dir : null),
        },
        { formatFilePathString: async str => str },
        { analyze: async () => opt.tsInfo ?? tsInfo() },
        {
            analyzeAll: async () => {},
            analyzeMetadata: async () => ({}),
            analyzeTsInfo: async () => false,
            saveTsInfo: async () => {},
            applyStoredChannelInfo: async () => false,
            toMetadataResult: v => v,
        },
    );

    return { model, state };
}

test('a TS upload without recordedId builds the program info from the broadcast stream', async () => {
    const dir = mkTmpDir();
    const uploaded = path.join(dir, 'uploaded.ts');
    fs.writeFileSync(uploaded, 'x');

    const { model, state } = buildModel({ dir });

    const recordedId = await model.addUploadedVideoFile({
        parentDirectoryName: 'recorded',
        viewName: 'sample.ts',
        fileType: 'ts',
        fileName: 'sample.ts',
        filePath: uploaded,
    });

    assert.equal(recordedId, 500);
    const recorded = state.inserted[0];
    assert.equal(recorded.name, '被災地からの声');
    assert.equal(recorded.channelId, 3241621504);
    assert.equal(recorded.channelName, 'ＮＨＫ総合１・福島');
    assert.equal(recorded.startAt, 1785544200000);
    // EIT の番組長 (900 秒) から終了時刻を決める
    assert.equal(recorded.endAt, 1785544200000 + 900 * 1000);
    assert.equal(recorded.genre1, 0);
    assert.equal(recorded.subGenre1, 9);
    assert.equal(state.insertedVideoFiles[0].recordedId, 500);
});

test('service extraction failure leaves the original TS intact and removes its partial output', async () => {
    const dir = mkTmpDir();
    const sourcePath = path.join(dir, 'source.ts');
    fs.writeFileSync(sourcePath, 'not a transport stream');
    const sourceRecorded = {
        id: 701,
        recordAllServices: true,
        isRecording: false,
        endReason: null,
        startAt: 1785544200000,
        endAt: 1785545100000,
        channelId: 3241621504,
        name: '親番組',
        ruleId: null,
    };
    const { model, state } = buildModel({ dir, existingRecorded: sourceRecorded });
    model.videoFileDB.findRecordedId = async () => [
        { id: 702, recordedId: 701, type: 'ts', parentDirectoryName: 'recorded', filePath: 'source.ts' },
    ];

    await assert.rejects(model.splitRecordedService(701, 21505), /TsServiceFilterServiceNotFound:21505/);

    assert.equal(fs.readFileSync(sourcePath, 'utf8'), 'not a transport stream');
    assert.deepEqual(fs.readdirSync(dir), ['source.ts']);
    assert.equal(state.inserted.length, 0);
});

test('service extraction failure never removes a pre-existing output path', async () => {
    const dir = mkTmpDir();
    const sourcePath = path.join(dir, 'source.ts');
    const existingOutputPath = path.join(dir, 'source.service-21505-702.ts');
    fs.writeFileSync(sourcePath, 'not a transport stream');
    fs.writeFileSync(existingOutputPath, 'owned by another recording');
    const sourceRecorded = {
        id: 701,
        recordAllServices: true,
        isRecording: false,
        endReason: null,
        startAt: 1785544200000,
        endAt: 1785545100000,
        channelId: 3241621504,
        name: '親番組',
        ruleId: null,
    };
    const { model } = buildModel({ dir, existingRecorded: sourceRecorded });
    model.videoFileDB.findRecordedId = async () => [
        { id: 702, recordedId: 701, type: 'ts', parentDirectoryName: 'recorded', filePath: 'source.ts' },
    ];

    await assert.rejects(model.splitRecordedService(701, 21505), /TsServiceFilterServiceNotFound:21505/);

    assert.equal(fs.readFileSync(existingOutputPath, 'utf8'), 'owned by another recording');
});

test('service extraction writes a derived recording when the service has no Channel row', async () => {
    const dir = mkTmpDir();
    const sourcePath = path.join(dir, 'source.ts');
    const sourceData = serviceTs(21505);
    fs.writeFileSync(sourcePath, sourceData);
    const sourceRecorded = {
        id: 701,
        recordAllServices: true,
        isRecording: false,
        endReason: null,
        startAt: 1785544200000,
        endAt: 1785545100000,
        channelId: 3241621504,
        name: '親番組',
        ruleId: null,
    };
    const serviceInfo = tsInfo({ serviceId: 21505, eventName: '臨時サービス番組' });
    const { model, state } = buildModel({ dir, existingRecorded: sourceRecorded, tsInfo: serviceInfo, channelDB: { findId: async () => null, findNetworkIdAndServiceId: async () => null } });
    model.videoFileDB.findRecordedId = async () => [
        { id: 702, recordedId: 701, type: 'ts', parentDirectoryName: 'recorded', filePath: 'source.ts' },
    ];

    const childRecordedId = await model.splitRecordedService(701, 21505);

    assert.equal(childRecordedId, 500);
    assert.equal(state.inserted[0].channelId, 3241621505);
    assert.equal(state.inserted[0].name, '臨時サービス番組');
    assert.equal(state.insertedVideoFiles[0].recordedId, 500);
    assert.equal(fs.readFileSync(sourcePath).equals(sourceData), true);
    assert.equal(fs.existsSync(path.join(dir, 'source.service-21505-702.ts')), true);
    assert.equal(fs.readdirSync(dir).some(name => name.includes('.partial-')), false);
});

test('a tsreplace output (fileType encoded, .ts extension) is accepted because it still has PSI/SI', async () => {
    const dir = mkTmpDir();
    const uploaded = path.join(dir, 'uploaded.ts');
    fs.writeFileSync(uploaded, 'x');

    const { model, state } = buildModel({ dir });

    // tsreplace は映像だけ差し替えるので出力の拡張子は .ts のまま。
    // シークできるよう fileType は encoded で登録されるが PSI/SI は残っている
    const recordedId = await model.addUploadedVideoFile({
        parentDirectoryName: 'recorded',
        viewName: 'sample.ts',
        fileType: 'encoded',
        fileName: 'sample.ts',
        filePath: uploaded,
    });

    assert.equal(recordedId, 500);
    assert.equal(state.inserted[0].name, '被災地からの声');
    assert.equal(state.insertedVideoFiles[0].type, 'encoded');
});

test('an encoded upload without recordedId is refused and the temporary file is removed', async () => {
    const dir = mkTmpDir();
    const uploaded = path.join(dir, 'uploaded.mp4');
    fs.writeFileSync(uploaded, 'x');

    const { model, state } = buildModel({ dir });

    await assert.rejects(
        () =>
            model.addUploadedVideoFile({
                parentDirectoryName: 'recorded',
                viewName: 'sample.mp4',
                fileType: 'encoded',
                fileName: 'sample.mp4',
                filePath: uploaded,
            }),
        /RecordedIdIsRequired/,
    );

    assert.equal(state.inserted.length, 0);
    assert.equal(fs.existsSync(uploaded), false);
});

test('a TS whose broadcaster cannot be resolved is refused instead of guessing', async () => {
    const dir = mkTmpDir();
    const uploaded = path.join(dir, 'uploaded.ts');
    fs.writeFileSync(uploaded, 'x');

    // channel テーブルに無い放送局 (取り違えると実況や番組表がずれるため登録しない)
    const { model, state } = buildModel({ dir, tsInfo: tsInfo({ networkId: 1, serviceId: 2 }) });

    await assert.rejects(
        () =>
            model.addUploadedVideoFile({
                parentDirectoryName: 'recorded',
                viewName: 'sample.ts',
                fileType: 'ts',
                fileName: 'sample.ts',
                filePath: uploaded,
            }),
        /ChannelIsNotFound/,
    );

    assert.equal(state.inserted.length, 0);
    assert.equal(fs.existsSync(uploaded), false);
});

test('the recording start time falls back to TDT when the EIT has no start time', async () => {
    const dir = mkTmpDir();
    const uploaded = path.join(dir, 'uploaded.ts');
    fs.writeFileSync(uploaded, 'x');

    const { model, state } = buildModel({
        dir,
        tsInfo: tsInfo({ eventStartAt: null, eventDuration: null, eventName: null }),
    });

    await model.addUploadedVideoFile({
        parentDirectoryName: 'recorded',
        viewName: 'sample.ts',
        fileType: 'ts',
        fileName: 'sample.ts',
        filePath: uploaded,
    });

    const recorded = state.inserted[0];
    assert.equal(recorded.startAt, 1785544260000);
    // 番組長が取れないので実測尺 (120 秒) で埋める
    assert.equal(recorded.endAt, 1785544260000 + 120 * 1000);
    // 番組名も取れない場合はファイル名を使う
    assert.equal(recorded.name, 'sample');
});

test('a collided destination sidecar remains untouched and the original evidence is retained', async t => {
    const dir = mkTmpDir();
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const uploaded = path.join(dir, 'uploaded.ts');
    const evidence = path.join(dir, 'uploaded.cm-detection.json');
    const existing = path.join(dir, 'sample.cm-detection.json');
    const sourceData = { videoFileName: 'uploaded.ts', chapterWritten: true };
    const existingData = { videoFileName: 'protected.ts', chapterWritten: true };
    fs.writeFileSync(uploaded, 'recording');
    fs.writeFileSync(evidence, JSON.stringify(sourceData));
    fs.writeFileSync(existing, JSON.stringify(existingData));
    const { model } = buildModel({ dir });
    await model.addUploadedVideoFile({
        parentDirectoryName: 'recorded',
        viewName: 'sample.ts',
        fileType: 'ts',
        fileName: 'sample.ts',
        filePath: uploaded,
    });
    assert.deepEqual(JSON.parse(fs.readFileSync(existing, 'utf8')), existingData);
    assert.deepEqual(JSON.parse(fs.readFileSync(evidence, 'utf8')), sourceData);
});

test('uncertain DB registration during move preserves source and destination', async t => {
    const dir=mkTmpDir();t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    const source=path.join(dir,'source.ts');
    fs.writeFileSync(source,Buffer.alloc(376,0x47));
    const {model}=buildModel({dir});
    model.videoFileDB.insertOnce=async()=>{throw Error('DB offline');};
    await assert.rejects(model.addUploadedVideoFile({parentDirectoryName:'recorded',viewName:'saved.ts',fileType:'ts',
        fileName:'saved.ts',filePath:source}),/DB offline/);
    assert.equal(fs.statSync(source).size,376);
    assert.deepEqual(fs.readFileSync(source),fs.readFileSync(path.join(dir,'saved.ts')));
});
test('metadata analysis failure after registration never unlinks the registered recording',async t=>{
    const dir=mkTmpDir();t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    const source=path.join(dir,'source.ts');fs.writeFileSync(source,'original');
    const {model,state}=buildModel({dir});
    model.videoFileAnalyzeModel.analyzeAll=async()=>{throw Error('ffprobe failed');};
    assert.equal(await model.addUploadedVideoFile({parentDirectoryName:'recorded',viewName:'saved.ts',fileType:'ts',
        fileName:'saved.ts',filePath:source}),500);
    assert.equal(state.insertedVideoFiles.length,1);
    assert.equal(fs.readFileSync(path.join(dir,'saved.ts'),'utf8'),'original');
});
