'use strict';
require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const TransferRegistrar = require('../../dist/model/transfer/TransferRegistrar').default;
const { TransferError } = require('../../dist/model/transfer/TransferTypes');

const tmpRoot = () => fs.mkdtempSync(path.join(os.tmpdir(), 'transfer-reg-'));
const sha = buf => crypto.createHash('sha256').update(buf).digest('hex');

test('検証はサイズと SHA-256 を確かめ、食い違いや欠落を区別して拒否する', async () => {
    const dir = tmpRoot();
    const file = path.join(dir, 'a.ts');
    const body = Buffer.alloc(188 * 40, 0x47);
    fs.writeFileSync(file, body);

    const ok = await TransferRegistrar.verifyFile(file, body.length, sha(body));
    assert.equal(ok.bytes, body.length);
    assert.equal(ok.sha256, sha(body));
    // 期待値が無ければ計算結果だけを返す
    assert.equal((await TransferRegistrar.verifyFile(file, null, null)).sha256, sha(body));

    await assert.rejects(() => TransferRegistrar.verifyFile(file, body.length + 1, null), { code: 'VERIFY_SIZE_MISMATCH' });
    await assert.rejects(() => TransferRegistrar.verifyFile(file, null, 'b'.repeat(64)), { code: 'VERIFY_SHA256_MISMATCH' });
    await assert.rejects(() => TransferRegistrar.verifyFile(path.join(dir, 'none.ts'), null, null), { code: 'FILE_MISSING' });
    fs.writeFileSync(path.join(dir, 'empty.ts'), '');
    await assert.rejects(() => TransferRegistrar.verifyFile(path.join(dir, 'empty.ts'), null, null), { code: 'EMPTY_FILE' });
    assert.ok(new TransferError('FILE_MISSING') instanceof Error);
    fs.rmSync(dir, { recursive: true, force: true });
});

const makeRegistrar = ({ recorded, channels = [], duplicates = [], tsInfo = null, tsThrows = false, configDirs }) => {
    const calls = { created: [], added: [], deleted: [], emitted: [] };
    const registrar = new TransferRegistrar(
        { getLogger: () => ({ system: { info() {}, warn() {}, error() {}, debug() {} } }) },
        { getConfig: () => ({ recorded: configDirs, recording: {} }) },
        {
            async createNewRecorded(option) { calls.created.push(option); return 77; },
            async addVideoFile(option) { calls.added.push(option); return 55; },
            async delete(id) { calls.deleted.push(id); if (recorded.failAdd) throw new Error('x'); },
        },
        { async findDuplicateCandidates() { return duplicates; } },
        {
            async findNetworkIdAndServiceId() { return channels.find(c => c.networkId) ?? null; },
            async findAll() { return channels; },
        },
        { async analyze() { if (tsThrows) throw new Error('not ts'); return tsInfo; } },
        { async getInfo() { return { duration: 120, size: 1, bitRate: 1 }; } },
        { emitAddUploadedVideoFile(...args) { calls.emitted.push(args); } },
    );
    return { registrar, calls };
};

test('取り込みは放送局を TS → 外部の放送局名の順に特定し、新規の録画として登録する', async () => {
    const dir = tmpRoot();
    const file = path.join(dir, 'rec', 'x.ts');
    fs.mkdirSync(path.dirname(file));
    fs.writeFileSync(file, Buffer.alloc(188 * 10, 0x47));
    const configDirs = [{ name: 'main', path: dir }];
    const channels = [{ id: 3, name: 'ＮＨＫ総合', halfWidthName: 'NHK総合' }];
    const { registrar, calls } = makeRegistrar({ recorded: {}, channels, configDirs, tsThrows: true });

    const result = await registrar.register({
        filePath: file, expectedBytes: null, expectedSha256: null, title: '朝のニュース',
        meta: { channelName: 'NHK総合', startAt: 1700000000000, durationSec: 600, description: '説明' },
    });
    assert.equal(result.recordedId, 77);
    assert.equal(result.videoFileId, 55);
    assert.equal(calls.created.length, 1);
    assert.equal(calls.created[0].channelId, 3);
    assert.equal(calls.created[0].name, '朝のニュース');
    assert.equal(calls.created[0].startAt, 1700000000000);
    assert.equal(calls.created[0].endAt, 1700000000000 + 600 * 1000);
    assert.equal(calls.created[0].description, '説明');
    assert.equal(calls.added[0].parentDirectoryName, 'main');
    assert.equal(calls.added[0].filePath, path.join('rec', 'x.ts'));
    assert.equal(calls.added[0].isExternalFile, false);
    assert.deepEqual(calls.emitted[0], [55, true, 77]);
    fs.rmSync(dir, { recursive: true, force: true });
});

test('強い一致の既存録画があれば番組行を増やさず、そこへ保存先だけを追加する', async () => {
    const dir = tmpRoot();
    const file = path.join(dir, 'y.ts');
    fs.writeFileSync(file, Buffer.alloc(188 * 4, 0x47));
    const tsInfo = { networkId: 1, serviceId: 2, eventId: 3, eventStartAt: 1700000000000, eventDuration: 60, eventName: '番組', eventDescription: null };
    const channels = [{ id: 9, name: 'A', networkId: 1 }];
    const { registrar, calls } = makeRegistrar({
        recorded: {}, channels, tsInfo, configDirs: [{ name: 'main', path: dir }],
        duplicates: [{ id: 42, channelId: 9, startAt: 1700000000000, name: '番組', programId: null }],
    });
    const result = await registrar.register({ filePath: file, expectedBytes: null, expectedSha256: null, title: '', meta: null });
    assert.equal(result.recordedId, 42);
    assert.equal(calls.created.length, 0);
    assert.equal(calls.emitted[0][1], false, '既存の録画へ追加したのでサムネイルは既存を使う');
    fs.rmSync(dir, { recursive: true, force: true });
});

test('放送局が特定できなければ CHANNEL_UNRESOLVED で止め、保存先の外のファイルは拒否する', async () => {
    const dir = tmpRoot();
    const file = path.join(dir, 'z.ts');
    fs.writeFileSync(file, Buffer.alloc(188 * 4, 0x47));
    const { registrar } = makeRegistrar({ recorded: {}, channels: [], tsThrows: true, configDirs: [{ name: 'main', path: dir }] });
    await assert.rejects(() => registrar.register({ filePath: file, expectedBytes: null, expectedSha256: null, title: 't', meta: null }), { code: 'CHANNEL_UNRESOLVED' });
    await assert.rejects(() => registrar.register({ filePath: path.join(os.tmpdir(), 'outside.ts'), expectedBytes: null, expectedSha256: null, title: 't', meta: null }), { code: 'OUTPUT_OUTSIDE_RECORDED_DIR' });
    assert.equal(registrar.findRecordedDirFor(path.join(dir, '..', 'escape.ts')), null);
    fs.rmSync(dir, { recursive: true, force: true });
});

test('uncertain registration preserves the new row and transferred file', async () => {
    const dir = tmpRoot();
    const file = path.join(dir, 'w.ts');
    fs.writeFileSync(file, Buffer.alloc(188 * 4, 0x47));
    const { registrar, calls } = makeRegistrar({ recorded: { failAdd: true }, channels: [{ id: 1, name: 'A', networkId: 1 }], tsInfo: { networkId: 1, serviceId: 2, eventId: 3, eventStartAt: 1, eventDuration: 1, eventName: 'n', eventDescription: null }, configDirs: [{ name: 'main', path: dir }] });
    registrar.recordedManage.addVideoFile = async () => { throw new Error('boom'); };
    await assert.rejects(() => registrar.register({ filePath: file, expectedBytes: null, expectedSha256: null, title: 't', meta: null }), { message: 'boom' });
    assert.deepEqual(calls.deleted, []);
    assert.equal(fs.statSync(file).size,188*4);
    fs.rmSync(dir, { recursive: true, force: true });
});
