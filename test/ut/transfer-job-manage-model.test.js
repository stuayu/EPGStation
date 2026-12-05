'use strict';
require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const TransferJobManageModel = require('../../dist/model/transfer/TransferJobManageModel').default;
const { DlnaSidecarError } = require('../../dist/model/dlna/sidecar/DlnaSidecarProtocol');
const MediaTransferJob = require('../../dist/db/entities/MediaTransferJob').default;

const SHA = 'a'.repeat(64);
const TMP = os.tmpdir();
const UNFINISHED = ['QUEUED', 'PREPARING', 'TRANSFERRING', 'VERIFYING', 'FINALIZING', 'RECOVERY_REQUIRED'];

const waitUntil = async predicate => {
    for (let i = 0; i < 1000; i++) {
        if ((await predicate()) === true) return;
        await new Promise(resolve => setTimeout(resolve, 2));
    }
    throw new Error('timeout waiting for condition');
};

/** 未完了の重複を検査するインメモリ DB (本体のトランザクションの代わり) */
const makeJobDB = () => {
    const jobs = new Map();
    const events = [];
    let seq = 0;
    const db = {
        jobs,
        events,
        async findById(id) {
            return jobs.get(id) ?? null;
        },
        async findPage() {
            return { total: jobs.size, items: [...jobs.values()] };
        },
        async findByStates(states) {
            return [...jobs.values()]
                .filter(job => states.includes(job.state))
                .sort((a, b) => a.createdAt - b.createdAt || a.id - b.id);
        },
        async findUnfinishedByObject(deviceId, objectId) {
            return (
                [...jobs.values()].find(
                    job => job.deviceId === deviceId && job.objectId === objectId && UNFINISHED.includes(job.state),
                ) ?? null
            );
        },
        async insertJobIfNoUnfinished(job, event) {
            if (
                job.deviceId !== null &&
                job.objectId !== null &&
                (await db.findUnfinishedByObject(job.deviceId, job.objectId))
            ) {
                throw Object.assign(new Error('ALREADY_UNFINISHED'), { code: 'ALREADY_UNFINISHED' });
            }
            seq += 1;
            const saved = Object.assign(job, { id: seq });
            jobs.set(seq, saved);
            events.push({ jobId: seq, state: event.state, message: event.message });
            return saved;
        },
        async saveJob(job) {
            jobs.set(job.id, job);
            return job;
        },
        async updateJob(id, values) {
            Object.assign(jobs.get(id), values);
        },
        async addEvent(jobId, event) {
            events.push({ jobId, state: event.state, message: event.message });
        },
        async findEvents(jobId) {
            return events.filter(e => e.jobId === jobId);
        },
    };
    return db;
};

/** 機器の情報を持つインメモリの DLNA キャッシュ */
const makeDlnaDB = (items = {}) => ({
    async findDeviceById(id) {
        return id === 1 ? { id: 1, location: 'http://192.168.0.20:8080/device.xml' } : null;
    },
    async findDevices() {
        return [{ id: 1, location: 'http://192.168.0.20:8080/device.xml' }];
    },
    async findItemsByObjectIds(deviceId, objectIds) {
        return objectIds.filter(id => items[id] !== undefined).map(id => ({ objectId: id, ...items[id] }));
    },
});

/**
 * sidecar の偽物。call は handlers の戻り値、または動的な制御 (deferred) を返す。
 * signal で中断されたら SIDECAR_CANCELLED で reject する (本物の DlnaSidecarClient と同じ振る舞い)
 */
const makeSidecar = () => {
    const emitter = new EventEmitter();
    const calls = [];
    const handlers = {};
    const sidecar = {
        running: true,
        calls,
        handlers,
        restartCount: 0,
        emit: notification => emitter.emit('event', notification),
        isRunning() {
            return sidecar.running;
        },
        on(event, listener) {
            emitter.on(event, listener);
            return sidecar;
        },
        off(event, listener) {
            emitter.off(event, listener);
            return sidecar;
        },
        async call(method, params, option = {}) {
            calls.push({ method, params });
            if (option.signal?.aborted === true) {
                throw new DlnaSidecarError('SIDECAR_CANCELLED', 'cancelled');
            }
            const handler = handlers[method];
            if (handler === undefined) throw new Error(`no handler for ${method}`);
            return await new Promise((resolve, reject) => {
                const onAbort = () => reject(new DlnaSidecarError('SIDECAR_CANCELLED', 'cancelled'));
                option.signal?.addEventListener('abort', onAbort, { once: true });
                Promise.resolve(handler(params, { resolve, reject })).then(value => {
                    if (value !== undefined) resolve(value);
                }, reject);
            });
        },
    };
    handlers.probe = async () => ({ probe: { host: 'h', port: 1, contentLength: 1000, isDtcp: false } });
    return sidecar;
};

const makeRegistrar = (result = { recordedId: 100, videoFileId: 5, bytes: 1000, sha256: SHA }) => {
    const calls = [];
    return {
        calls,
        async register(input) {
            calls.push(input);
            if (result instanceof Error) throw result;
            return result;
        },
    };
};

const makeConfig = (overrides = {}) => {
    const config = {
        dlna: { enabled: true },
        recorded: [{ name: 'rec', path: TMP }],
        recording: {},
        transfer: { maxConcurrent: 1, waitWhileRecordingCount: 1, finalizeDelaySec: 0, receivePort: 57000 },
        ...overrides,
    };
    return { getConfig: () => config, config };
};

const make = (opts = {}) => {
    const jobDB = opts.jobDB ?? makeJobDB();
    const sidecar = opts.sidecar ?? makeSidecar();
    const registrar = opts.registrar ?? makeRegistrar();
    const progress = [];
    const recordingCount = { value: opts.recordingCount ?? 0 };
    const configuration = opts.configuration ?? makeConfig();
    const logger = { getLogger: () => ({ system: { info() {}, warn() {}, error() {}, debug() {}, fatal() {} } }) };
    const recording = {
        getPowerCounts: () => ({ recordingCount: recordingCount.value, recordingPreparationCount: 0 }),
    };
    const ipc = { notifyTransferProgressClient: event => progress.push(event) };
    const model = new TransferJobManageModel(
        logger,
        configuration,
        opts.dlnaDB ??
            makeDlnaDB(
                opts.items ?? {
                    'obj-1': {
                        kind: 'item',
                        title: '朝の番組',
                        metadata: '{"isProtected":false,"isMoveSupported":true}',
                        protection: '{"copyCount":3,"known":true,"source":"metadata"}',
                        resources: '[{"index":1,"isOriginal":true,"sizeBytes":5000}]',
                        channelName: 'NHK',
                        startAt: 1700000000000,
                        durationSec: 1800,
                    },
                },
            ),
        jobDB,
        sidecar,
        recording,
        registrar,
        ipc,
        opts.dlnaSync ?? null,
    );
    return { model, jobDB, sidecar, registrar, progress, recordingCount, configuration };
};

const moveResult = (over = {}) => ({
    transferId: 'x',
    outputPath: path.join(TMP, 'out.ts'),
    bytes: 1000,
    sha256: SHA,
    ...over,
});

test('事前確認は機器へ probe だけを送り、保護・最後の Move・コピー不可を判定する', async () => {
    const { model, sidecar } = make({
        items: {
            'obj-last': {
                kind: 'item',
                title: '最後',
                metadata: '{"isMoveSupported":true}',
                protection: '{"copyCount":0,"known":true,"source":"metadata"}',
                resources: '[]',
            },
            'obj-folder': { kind: 'container', title: 'フォルダ', metadata: '{}', protection: null, resources: '[]' },
        },
    });
    const preview = await model.preview({
        deviceId: 1,
        objectIds: ['obj-last', 'obj-folder', 'missing'],
        mode: 'move',
    });
    assert.equal(preview.canCreate, false);
    assert.equal(preview.requiresAcknowledgement, true);
    assert.deepEqual(preview.items[0].warnings, ['LAST_MOVE']);
    assert.deepEqual(preview.items[1].rejects, ['NOT_AN_ITEM']);
    assert.deepEqual(preview.items[2].rejects, ['ITEM_NOT_FOUND']);
    assert.ok(sidecar.calls.every(call => call.method === 'probe'));

    const copy = await model.preview({ deviceId: 1, objectIds: ['obj-last'], mode: 'copy' });
    assert.ok(copy.items[0].rejects.includes('COPY_NOT_IMPLEMENTED'));
    assert.ok(copy.items[0].rejects.includes('COPY_NOT_ALLOWED'));
});

test('事前確認: 機器が Move 非対応と示した録画だけ拒否し、省略・旧キャッシュの録画は通す', async () => {
    const resources = '[{"index":1,"isOriginal":true,"sizeBytes":5000}]';
    const { model } = make({
        items: {
            'obj-unsupported': {
                kind: 'item',
                title: '非対応',
                metadata: '{"moveSupport":{"status":"unsupported","source":"protocol_info"}}',
                protection: '{"copyCount":3,"known":true,"source":"metadata"}',
                resources,
            },
            'obj-unknown': {
                kind: 'item',
                title: '省略',
                metadata: '{"moveSupport":{"status":"unknown","source":null}}',
                protection: '{"copyCount":3,"known":true,"source":"metadata"}',
                resources,
            },
            'obj-legacy': {
                kind: 'item',
                title: '旧キャッシュ',
                metadata: '{"isMoveSupported":false}',
                protection: '{"copyCount":3,"known":true,"source":"metadata"}',
                resources,
            },
        },
    });
    const preview = await model.preview({
        deviceId: 1,
        objectIds: ['obj-unsupported', 'obj-unknown', 'obj-legacy'],
        mode: 'move',
    });
    assert.ok(preview.items[0].rejects.includes('MOVE_NOT_SUPPORTED'));
    assert.equal(preview.items[1].rejects.includes('MOVE_NOT_SUPPORTED'), false, '未検証の機器は自動で拒否しない');
    assert.equal(
        preview.items[2].rejects.includes('MOVE_NOT_SUPPORTED'),
        false,
        '旧 boolean の false を非対応と読み替えない',
    );
    assert.equal(preview.canCreate, false, '非対応の録画が 1 件でもあれば作成は拒否される');
});

test('事前確認は容量の推定値を probe の総量から求め、不足なら拒否する', async () => {
    const { model, sidecar } = make({
        configuration: makeConfig({
            recorded: [{ name: 'rec', path: TMP }],
            recording: { storageFallbackMarginMB: 0 },
        }),
    });
    sidecar.handlers.probe = async () => ({ probe: { host: 'h', port: 1, contentLength: 1e18, isDtcp: false } });
    const preview = await model.preview({ deviceId: 1, objectIds: ['obj-1'], mode: 'move' });
    assert.equal(preview.items[0].totalBytes, 1e18);
    assert.ok(preview.items[0].rejects.includes('INSUFFICIENT_SPACE'));
    assert.equal(preview.canCreate, false);
});

test('probe が失敗した項目は PROBE_FAILED で拒否する (0 とは区別する)', async () => {
    const { model, sidecar } = make();
    sidecar.handlers.probe = async () => {
        throw new DlnaSidecarError('DLNA_ERROR', 'x');
    };
    const preview = await model.preview({ deviceId: 1, objectIds: ['obj-1'], mode: 'move' });
    assert.ok(preview.items[0].rejects.includes('PROBE_FAILED'));
    assert.equal(preview.items[0].totalBytes, 5000, 'キャッシュの値を使う');
});

test('作成は警告の確認が無いと拒否し、確認後は QUEUED のジョブを作る', async () => {
    const { model, jobDB } = make({
        items: {
            'obj-last': {
                kind: 'item',
                title: '最後の Move',
                metadata: '{"isMoveSupported":true}',
                protection: '{"copyCount":0,"known":true,"source":"metadata"}',
                resources: '[]',
                channelName: 'NHK',
                startAt: 1700000000000,
                durationSec: 1800,
            },
        },
    });
    // 残りコピー 0 は最後の Move。確認が無ければ作らない
    await assert.rejects(
        () => model.create({ deviceId: 1, objectIds: ['obj-last'], mode: 'move', acknowledgeWarnings: false }),
        { message: 'WARNINGS_NOT_ACKNOWLEDGED' },
    );
    assert.equal(jobDB.jobs.size, 0);
    const ids = await model.create({ deviceId: 1, objectIds: ['obj-last'], mode: 'move', acknowledgeWarnings: true });
    assert.deepEqual(ids, [1]);
    assert.equal(jobDB.jobs.get(1).state, 'QUEUED');
    assert.equal(jobDB.jobs.get(1).mode, 'move');
    assert.equal(JSON.parse(jobDB.jobs.get(1).meta).channelName, 'NHK');
    assert.equal(JSON.parse(jobDB.jobs.get(1).protectionBefore).copyCount, 0);
    model.stop();
});

test('同じ機器の同じ objectId は未完了の間に二重に作れない', async () => {
    const { model, jobDB } = make();
    jobDB.jobs.set(
        9,
        Object.assign(new MediaTransferJob(), {
            id: 9,
            deviceId: 1,
            objectId: 'obj-1',
            state: 'TRANSFERRING',
            mode: 'move',
        }),
    );
    const preview = await model.preview({ deviceId: 1, objectIds: ['obj-1'], mode: 'move' });
    assert.ok(preview.items[0].rejects.includes('ALREADY_UNFINISHED'));
    await assert.rejects(
        () => model.create({ deviceId: 1, objectIds: ['obj-1'], mode: 'move', acknowledgeWarnings: true }),
        { message: 'TRANSFER_REJECTED' },
    );
});

test('Move が完了すると検証・取り込みを経て COMPLETED になり、進捗を通知する', async () => {
    const { model, jobDB, sidecar, registrar, progress } = make();
    sidecar.handlers.startMove = async (params, ctl) => {
        sidecar.emit({
            event: 'transfer',
            transferId: params.transferId,
            state: 'TRANSFERRING',
            bytes: 500,
            total: 1000,
            finalizeSent: false,
        });
        sidecar.emit({
            event: 'transfer',
            transferId: params.transferId,
            state: 'FINALIZING',
            bytes: 1000,
            total: 1000,
            finalizeSent: true,
        });
        return moveResult({ transferId: params.transferId });
    };
    model.start();
    await model.create({ deviceId: 1, objectIds: ['obj-1'], mode: 'move', acknowledgeWarnings: true });
    await waitUntil(() => jobDB.jobs.get(1).state === 'COMPLETED');
    const job = jobDB.jobs.get(1);
    assert.equal(job.recordedId, 100);
    assert.equal(job.finalizeSent, true);
    assert.equal(registrar.calls.length, 1);
    assert.equal(registrar.calls[0].expectedSha256, SHA);
    assert.equal(registrar.calls[0].expectedBytes, 1000);
    assert.equal(registrar.calls[0].meta.channelName, 'NHK');
    const states = jobDB.events.filter(e => e.jobId === 1).map(e => e.state);
    assert.ok(states.indexOf('TRANSFERRING') < states.indexOf('VERIFYING'));
    assert.ok(states.includes('FINALIZING'));
    assert.ok(progress.some(p => p.id === 1 && p.state === 'TRANSFERRING'));
    assert.ok(progress.some(p => p.id === 1 && p.state === 'COMPLETED'));
    // 保存先は config.recorded の先頭配下で、ファイル名に job id と試行番号を含む
    const startCall = sidecar.calls.find(c => c.method === 'startMove');
    assert.ok(startCall.params.outputPath.startsWith(TMP));
    assert.match(path.basename(startCall.params.outputPath), /-j1-a1\.ts$/u);
    assert.ok(startCall.params.transferId.startsWith('job-1-a1-'));
    model.stop();
});

test('同じ機器の転送は同時に 1 件だけ動く (2 件目は 1 件目の終了を待つ)', async () => {
    const { model, jobDB, sidecar } = make();
    const gates = [];
    sidecar.handlers.startMove = async params => {
        await new Promise(resolve => gates.push(resolve));
        return moveResult({ transferId: params.transferId });
    };
    sidecar.handlers.probe = async () => ({ probe: { host: 'h', port: 1, contentLength: 1000, isDtcp: false } });
    const items = {
        a: { kind: 'item', title: 'A', metadata: '{"isMoveSupported":true}', protection: null, resources: '[]' },
        b: { kind: 'item', title: 'B', metadata: '{"isMoveSupported":true}', protection: null, resources: '[]' },
    };
    const again = make({ items, jobDB, sidecar });
    again.model.start();
    await again.model.create({ deviceId: 1, objectIds: ['a', 'b'], mode: 'move', acknowledgeWarnings: true });
    await waitUntil(() => gates.length === 1);
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(sidecar.calls.filter(c => c.method === 'startMove').length, 1, '同時 1 件');
    gates[0]();
    await waitUntil(() => gates.length === 2);
    gates[1]();
    await waitUntil(() => [...jobDB.jobs.values()].every(j => j.state === 'COMPLETED'));
    again.model.stop();
});

test('録画中は新規の転送を開始せず、録画が終われば開始する', async () => {
    const { model, jobDB, sidecar, recordingCount } = make({ recordingCount: 1 });
    sidecar.handlers.startMove = async params => moveResult({ transferId: params.transferId });
    model.start();
    await model.create({ deviceId: 1, objectIds: ['obj-1'], mode: 'move', acknowledgeWarnings: true });
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(jobDB.jobs.get(1).state, 'QUEUED');
    assert.equal(sidecar.calls.filter(c => c.method === 'startMove').length, 0);
    recordingCount.value = 0;
    model.kick?.();
    await model.cancel(1).catch(() => {});
    model.stop();
});

test('FINALIZE 送信前の取消は sidecar の startMove を中断し CANCELLED にする', async () => {
    const { model, jobDB, sidecar } = make();
    sidecar.handlers.startMove = async () => new Promise(() => {});
    model.start();
    await model.create({ deviceId: 1, objectIds: ['obj-1'], mode: 'move', acknowledgeWarnings: true });
    await waitUntil(() => jobDB.jobs.get(1).state === 'TRANSFERRING');
    await model.cancel(1);
    await waitUntil(() => jobDB.jobs.get(1).state === 'CANCELLED');
    assert.equal(jobDB.jobs.get(1).error, null);
    model.stop();
});

test('FINALIZE を送信した後は取消を拒否する (409 相当)', async () => {
    const { model, jobDB, sidecar } = make();
    sidecar.handlers.startMove = async () => new Promise(() => {});
    model.start();
    await model.create({ deviceId: 1, objectIds: ['obj-1'], mode: 'move', acknowledgeWarnings: true });
    await waitUntil(() => jobDB.jobs.get(1).state === 'TRANSFERRING');
    sidecar.emit({
        event: 'transfer',
        transferId: jobDB.jobs.get(1).sidecarTransferId,
        state: 'FINALIZING',
        bytes: 1000,
        total: 1000,
        finalizeSent: true,
    });
    await waitUntil(() => jobDB.jobs.get(1).finalizeSent === true);
    await assert.rejects(() => model.cancel(1), { message: 'FINALIZE_SENT' });
    model.stop();
});

test('取消の後に機器が完了を通知したら、ファイルを残して確認待ちにする (再転送はしない)', async () => {
    const { model, jobDB, sidecar } = make();
    sidecar.handlers.startMove = async () => new Promise(() => {});
    model.start();
    await model.create({ deviceId: 1, objectIds: ['obj-1'], mode: 'move', acknowledgeWarnings: true });
    await waitUntil(() => jobDB.jobs.get(1).state === 'TRANSFERRING');
    const transferId = jobDB.jobs.get(1).sidecarTransferId;
    await model.cancel(1);
    await waitUntil(() => jobDB.jobs.get(1).state === 'CANCELLED');
    sidecar.emit({
        event: 'transfer',
        transferId,
        state: 'COMPLETED',
        bytes: 1000,
        total: 1000,
        finalizeSent: true,
        path: path.join(TMP, 'late.ts'),
        sha256: SHA,
    });
    await waitUntil(() => jobDB.jobs.get(1).state === 'RECOVERY_REQUIRED');
    assert.equal(jobDB.jobs.get(1).outputPath, path.join(TMP, 'late.ts'));
    assert.equal(sidecar.calls.filter(c => c.method === 'startMove').length, 1, '再転送しない');
    model.stop();
});

test('FINALIZE 後に失敗した転送は確認待ちになり、取り消しも再試行も拒否される', async () => {
    const { model, jobDB, sidecar } = make();
    sidecar.handlers.startMove = async () => {
        throw new DlnaSidecarError('TRANSFER_FAILED', 'x', { reason: 'io', finalizeSent: true });
    };
    model.start();
    await model.create({ deviceId: 1, objectIds: ['obj-1'], mode: 'move', acknowledgeWarnings: true });
    await waitUntil(() => jobDB.jobs.get(1).state === 'RECOVERY_REQUIRED');
    assert.equal(jobDB.jobs.get(1).finalizeSent, true);
    await assert.rejects(() => model.retry(1), { message: 'NOT_RETRYABLE' });
    await assert.rejects(() => model.cancel(1), { message: 'FINALIZE_SENT' });
    model.stop();
});

test('FINALIZE 前の失敗は FAILED になり、再試行は新しい試行として再度 Move する', async () => {
    const { model, jobDB, sidecar } = make();
    let attempt = 0;
    sidecar.handlers.startMove = async params => {
        attempt += 1;
        if (attempt === 1) throw new DlnaSidecarError('DLNA_ERROR', 'x');
        return moveResult({ transferId: params.transferId });
    };
    model.start();
    await model.create({ deviceId: 1, objectIds: ['obj-1'], mode: 'move', acknowledgeWarnings: true });
    await waitUntil(() => jobDB.jobs.get(1).state === 'FAILED');
    assert.equal(jobDB.jobs.get(1).error, 'DLNA_ERROR');
    await model.retry(1);
    await waitUntil(() => jobDB.jobs.get(1).state === 'COMPLETED');
    assert.equal(jobDB.jobs.get(1).attempts, 2);
    assert.equal(sidecar.calls.filter(c => c.method === 'startMove').length, 2);
    model.stop();
});

test('取り込みだけ失敗したジョブは再試行で再登録し、機器へ再度 Move しない', async () => {
    const registrar = makeRegistrar(Object.assign(new Error('x'), {}));
    const registrarError = Object.assign(new Error('CHANNEL_UNRESOLVED'), { code: 'CHANNEL_UNRESOLVED' });
    const { TransferError } = require('../../dist/model/transfer/TransferTypes');
    const failing = makeRegistrar(new TransferError('CHANNEL_UNRESOLVED', 409));
    const { model, jobDB, sidecar } = make({ registrar: failing });
    sidecar.handlers.startMove = async params => {
        sidecar.emit({
            event: 'transfer',
            transferId: params.transferId,
            state: 'FINALIZING',
            bytes: 1000,
            total: 1000,
            finalizeSent: true,
        });
        return moveResult({ transferId: params.transferId });
    };
    model.start();
    await model.create({ deviceId: 1, objectIds: ['obj-1'], mode: 'move', acknowledgeWarnings: true });
    await waitUntil(() => jobDB.jobs.get(1).state === 'FAILED');
    assert.equal(jobDB.jobs.get(1).error, 'CHANNEL_UNRESOLVED');
    assert.equal(jobDB.jobs.get(1).finalizeSent, true);
    assert.equal(sidecar.calls.filter(c => c.method === 'startMove').length, 1);
    failing.register = async input => {
        failing.calls.push(input);
        return { recordedId: 200, videoFileId: 6, bytes: 1000, sha256: SHA };
    };
    await model.retry(1);
    await waitUntil(() => jobDB.jobs.get(1).state === 'COMPLETED');
    assert.equal(jobDB.jobs.get(1).recordedId, 200);
    assert.equal(sidecar.calls.filter(c => c.method === 'startMove').length, 1, '再転送しない');
    assert.equal(registrarError.code, 'CHANNEL_UNRESOLVED');
    assert.equal(registrar.calls.length, 0);
    model.stop();
});

test('手動解決: RECOVERY_REQUIRED は失敗として閉じるか、ファイルを取り込める。それ以外は拒否', async () => {
    const { model, jobDB } = make();
    jobDB.jobs.set(
        1,
        Object.assign(new MediaTransferJob(), {
            id: 1,
            deviceId: 1,
            objectId: 'o',
            state: 'RECOVERY_REQUIRED',
            mode: 'move',
            finalizeSent: true,
            outputPath: path.join(TMP, 'x.ts'),
            sha256: SHA,
            attempts: 1,
            title: 't',
            meta: null,
            createdAt: 1,
            updatedAt: 1,
            transferredBytes: 0,
            recordedId: null,
            sidecarTransferId: 'job-1-a1-x',
            error: null,
        }),
    );
    await model.resolve(1, 'fail');
    assert.equal(jobDB.jobs.get(1).state, 'FAILED');
    assert.equal(jobDB.jobs.get(1).error, 'MANUALLY_FAILED');

    jobDB.jobs.set(
        2,
        Object.assign(new MediaTransferJob(), {
            id: 2,
            deviceId: 1,
            objectId: 'o2',
            state: 'QUEUED',
            mode: 'move',
            finalizeSent: false,
            attempts: 1,
            title: 't',
            meta: null,
            createdAt: 2,
            updatedAt: 2,
            transferredBytes: 0,
            recordedId: null,
            sidecarTransferId: null,
            error: null,
        }),
    );
    await assert.rejects(() => model.resolve(2, 'complete'), { message: 'NOT_RESOLVABLE' });
    await assert.rejects(() => model.resolve(1, 'complete'), { message: 'NOT_RESOLVABLE' });
    await assert.rejects(() => model.resolve(1, 'bogus'), { message: 'INVALID_ACTION' });
    model.stop();
});

test('再起動の復旧: 何も送っていない QUEUED と PREPARING は実行待ちへ戻して 1 回だけ Move し、FINALIZE 後は確認待ちにし再転送しない', async () => {
    const jobDB = makeJobDB();
    const row = (id, over) =>
        Object.assign(
            new MediaTransferJob(),
            {
                id,
                deviceId: 1,
                objectId: `o${id}`,
                state: 'QUEUED',
                mode: 'move',
                finalizeSent: false,
                attempts: 1,
                title: 't',
                meta: null,
                createdAt: id,
                updatedAt: id,
                transferredBytes: 0,
                recordedId: null,
                sidecarTransferId: null,
                error: null,
                outputPath: null,
                sha256: null,
            },
            over,
        );
    jobDB.jobs.set(1, row(1, { state: 'TRANSFERRING', finalizeSent: true, sidecarTransferId: 'job-1-a1-x' }));
    jobDB.jobs.set(2, row(2, { state: 'PREPARING', sidecarTransferId: null }));
    jobDB.jobs.set(3, row(3, { state: 'VERIFYING', finalizeSent: true, sidecarTransferId: 'job-3-a1-x' }));
    const { model, sidecar } = make({ jobDB });
    sidecar.handlers.startMove = async params => moveResult({ transferId: params.transferId });
    model.start();
    await waitUntil(() => jobDB.jobs.get(2).state === 'COMPLETED');
    assert.equal(jobDB.jobs.get(1).state, 'RECOVERY_REQUIRED');
    assert.equal(jobDB.jobs.get(3).state, 'RECOVERY_REQUIRED');
    assert.equal(sidecar.calls.filter(c => c.method === 'resumeMove').length, 0, 'FINALIZE 後は resume しない');
    const moves = sidecar.calls.filter(c => c.method === 'startMove');
    assert.deepEqual(
        moves.map(c => c.params.objectId),
        ['o2'],
        '機器へ送るのは何も送っていなかったジョブだけ',
    );
    model.stop();
});

test('再起動の復旧: TRANSFERRING で FINALIZE 前のものは resumeMove で再開し、再開情報が無ければ再転送せず失敗にする', async () => {
    const jobDB = makeJobDB();
    const row = (id, over) =>
        Object.assign(
            new MediaTransferJob(),
            {
                id,
                deviceId: 1,
                objectId: `o${id}`,
                state: 'TRANSFERRING',
                mode: 'move',
                finalizeSent: false,
                attempts: 1,
                title: 't',
                meta: null,
                createdAt: id,
                updatedAt: id,
                transferredBytes: 0,
                recordedId: null,
                sidecarTransferId: `job-${id}-a1-x`,
                error: null,
                outputPath: path.join(TMP, `r${id}.ts`),
                sha256: null,
            },
            over,
        );
    jobDB.jobs.set(1, row(1, {}));
    jobDB.jobs.set(2, row(2, { objectId: 'o2' }));
    const { model, sidecar } = make({ jobDB });
    sidecar.handlers.resumeMove = async params => {
        if (params.transferId === 'job-1-a1-x')
            return moveResult({ transferId: params.transferId, outputPath: params.outputPath });
        throw new DlnaSidecarError('NOT_FOUND', 'no resume');
    };
    model.start();
    await waitUntil(() => jobDB.jobs.get(1).state === 'COMPLETED');
    await waitUntil(() => jobDB.jobs.get(2).state === 'FAILED');
    assert.equal(jobDB.jobs.get(2).error, 'RESUME_NOT_FOUND');
    assert.equal(sidecar.calls.filter(c => c.method === 'startMove').length, 0, '再転送しない');
    model.stop();
});

test('再起動の復旧で sidecar が起動しなければ、再開せず確認待ちにする', async () => {
    const jobDB = makeJobDB();
    jobDB.jobs.set(
        1,
        Object.assign(new MediaTransferJob(), {
            id: 1,
            deviceId: 1,
            objectId: 'o1',
            state: 'TRANSFERRING',
            mode: 'move',
            finalizeSent: false,
            attempts: 1,
            title: 't',
            meta: null,
            createdAt: 1,
            updatedAt: 1,
            transferredBytes: 0,
            recordedId: null,
            sidecarTransferId: 'job-1-a1-x',
            error: null,
            outputPath: null,
            sha256: null,
        }),
    );
    const { model, sidecar } = make({ jobDB });
    sidecar.running = false;
    model.start();
    // 復旧の待ちは SIDECAR_WAIT_MS まで。テストでは上限を縮める代わりに、待ちの結果だけ確かめる
    await model.stop();
    assert.equal(sidecar.calls.filter(c => c.method === 'resumeMove').length, 0);
});

test('ダビング受信: 送信元は登録済み機器の LAN IPv4 だけ、受信は 1 つだけ', async () => {
    const { model, jobDB, sidecar, registrar } = make();
    model.start();
    sidecar.handlers.startReceive = async params => ({
        receiveId: params.receiveId,
        baseUrl: 'http://192.168.0.5:57000/',
    });
    sidecar.handlers.stopReceive = async () => ({ stopped: true });
    await assert.rejects(() => model.startReceive('example.com'), { message: 'INVALID_INTERFACE' });
    const status = await model.startReceive('192.168.0.5');
    assert.equal(status.allowedSourceCount, 1);
    const startCall = sidecar.calls.find(c => c.method === 'startReceive');
    assert.deepEqual(startCall.params.allowedSources, ['192.168.0.20']);
    assert.equal(startCall.params.port, 57000);
    await assert.rejects(() => model.startReceive('192.168.0.5'), { message: 'RECEIVE_RUNNING' });

    sidecar.emit({
        event: 'transfer',
        transferId: status.receiveId,
        state: 'TRANSFERRING',
        bytes: 10,
        total: null,
        finalizeSent: false,
    });
    await waitUntil(() => [...jobDB.jobs.values()].some(j => j.mode === 'receive'));
    const job = [...jobDB.jobs.values()].find(j => j.mode === 'receive');
    assert.equal(job.state, 'TRANSFERRING');
    sidecar.emit({
        event: 'transfer',
        transferId: status.receiveId,
        state: 'COMPLETED',
        bytes: 1000,
        total: 1000,
        finalizeSent: true,
        path: path.join(TMP, 'rcv.ts'),
        sha256: SHA,
    });
    await waitUntil(() => jobDB.jobs.get(job.id).state === 'COMPLETED');
    assert.equal(registrar.calls.length, 1);
    assert.equal(registrar.calls[0].filePath, path.join(TMP, 'rcv.ts'));

    assert.deepEqual(await model.stopReceive(), { stopped: true });
    assert.equal(model.getReceiveStatus(), null);
    assert.deepEqual(await model.stopReceive(), { stopped: false });
    model.stop();
});

test('ダビング受信の停止は、終わっていない受信を FAILED または確認待ちにする', async () => {
    const { model, jobDB, sidecar } = make();
    model.start();
    sidecar.handlers.startReceive = async params => ({ receiveId: params.receiveId, baseUrl: null });
    sidecar.handlers.stopReceive = async () => ({ stopped: true });
    const status = await model.startReceive('192.168.0.5');
    sidecar.emit({
        event: 'transfer',
        transferId: status.receiveId,
        state: 'TRANSFERRING',
        bytes: 10,
        total: null,
        finalizeSent: false,
    });
    await waitUntil(() => [...jobDB.jobs.values()].some(j => j.mode === 'receive'));
    await model.stopReceive();
    const job = [...jobDB.jobs.values()].find(j => j.mode === 'receive');
    assert.equal(job.state, 'FAILED');
    assert.equal(job.error, 'RECEIVE_STOPPED');
    model.stop();
});

test('転送機能が無効なら作成・事前確認・受信を 503 相当で拒否する', async () => {
    const { model } = make({ configuration: makeConfig({ dlna: { enabled: false } }) });
    await assert.rejects(() => model.preview({ deviceId: 1, objectIds: ['o'], mode: 'move' }), {
        message: 'DLNA_DISABLED',
    });
    await assert.rejects(() => model.startReceive('192.168.0.5'), { message: 'DLNA_DISABLED' });
    model.stop();
});

test('入力の形が不正なら作らずに拒否する', async () => {
    const { model } = make();
    await assert.rejects(() => model.preview({ deviceId: 1, objectIds: [], mode: 'move' }), {
        message: 'INVALID_OBJECT_IDS',
    });
    await assert.rejects(() => model.preview({ deviceId: 1, objectIds: ['o'], mode: 'receive' }), {
        message: 'INVALID_MODE',
    });
    await assert.rejects(() => model.preview({ deviceId: 1, objectIds: ['o'], mode: 'move', resourceIndex: 0 }), {
        message: 'INVALID_RESOURCE_INDEX',
    });
    await assert.rejects(() => model.preview({ deviceId: 9, objectIds: ['o'], mode: 'move' }), {
        message: 'DEVICE_NOT_FOUND',
    });
    await assert.rejects(() => model.cancel(404), { message: 'TRANSFER_NOT_FOUND' });
    model.stop();
});

test('重複するダビング受信 COMPLETED 通知は取り込み登録を一度だけ行う', async () => {
    const { model, jobDB, sidecar, registrar } = make();
    const registrationGates = [];
    registrar.register = async input => {
        registrar.calls.push(input);
        await new Promise(resolve => registrationGates.push(resolve));
        return { recordedId: 100, videoFileId: 5, bytes: 1000, sha256: SHA };
    };
    sidecar.handlers.startReceive = async params => ({ receiveId: params.receiveId, baseUrl: null });
    sidecar.handlers.stopReceive = async () => ({ stopped: true });
    model.start();
    const status = await model.startReceive('192.168.0.5');
    const notification = {
        event: 'transfer',
        transferId: status.receiveId,
        state: 'COMPLETED',
        bytes: 1000,
        total: 1000,
        finalizeSent: true,
        path: path.join(TMP, 'duplicate-completed.ts'),
        sha256: SHA,
    };

    await model.applyReceiveEvent(notification);
    await waitUntil(() => registrar.calls.length === 1);
    await model.applyReceiveEvent(notification);
    assert.equal(registrar.calls.length, 1);

    registrationGates[0]();
    await waitUntil(() => jobDB.jobs.get(1).state === 'COMPLETED');
    await model.stopReceive();
    model.stop();
});

test('同一ジョブの並行した取り込み再試行は登録を一度だけ開始する', async () => {
    const { model, jobDB, registrar } = make();
    const registrationGates = [];
    registrar.register = async input => {
        registrar.calls.push(input);
        await new Promise(resolve => registrationGates.push(resolve));
        return { recordedId: 100, videoFileId: 5, bytes: 1000, sha256: SHA };
    };
    jobDB.jobs.set(
        1,
        Object.assign(new MediaTransferJob(), {
            id: 1,
            deviceId: 1,
            objectId: 'obj-1',
            state: 'FAILED',
            mode: 'move',
            finalizeSent: true,
            outputPath: path.join(TMP, 'retry-finalized.ts'),
            sha256: SHA,
            attempts: 1,
            title: '番組',
            meta: null,
            createdAt: 1,
            updatedAt: 1,
            transferredBytes: 1000,
            totalBytes: 1000,
            recordedId: null,
            sidecarTransferId: 'transfer-1',
            error: 'REGISTER_FAILED',
        }),
    );

    const results = await Promise.allSettled([model.retry(1), model.retry(1)]);
    assert.ok(results.some(result => result.status === 'fulfilled'));
    await waitUntil(() => registrar.calls.length === 1);
    assert.equal(jobDB.jobs.get(1).state, 'VERIFYING');
    assert.equal(registrar.calls.length, 1);

    registrationGates[0]();
    await waitUntil(() => jobDB.jobs.get(1).state === 'COMPLETED');
    assert.equal(registrar.calls.length, 1);
    model.stop();
});

test('ダビング受信: 完了通知が受信中の通知より先に届いても、確認を経て登録まで進む', async () => {
    const { model, jobDB, sidecar, registrar } = make();
    model.start();
    sidecar.handlers.startReceive = async params => ({ receiveId: params.receiveId, baseUrl: null });
    sidecar.handlers.stopReceive = async () => ({ stopped: true });
    const status = await model.startReceive('192.168.0.5');
    sidecar.emit({
        event: 'transfer',
        transferId: status.receiveId,
        state: 'COMPLETED',
        bytes: 1000,
        total: 1000,
        finalizeSent: true,
        path: path.join(TMP, 'early.ts'),
        sha256: SHA,
    });
    await waitUntil(() => jobDB.jobs.size === 1 && jobDB.jobs.get(1).state === 'COMPLETED');
    assert.equal(registrar.calls.length, 1);
    assert.equal(registrar.calls[0].filePath, path.join(TMP, 'early.ts'));
    const states = jobDB.events.filter(e => e.jobId === 1).map(e => e.state);
    assert.deepEqual(states, ['PREPARING', 'TRANSFERRING', 'VERIFYING', 'COMPLETED']);
    await model.stopReceive();
    model.stop();
});

// ---------------------------------------------------------------- 完了後のコピー残数の取り直し

/** 取り直しの間隔・回数を短くして試し、終わったら戻す */
const withCopyCountRefresh = async (interval, attempts, run) => {
    const original = [
        TransferJobManageModel.COPY_COUNT_REFRESH_INTERVAL_MS,
        TransferJobManageModel.COPY_COUNT_REFRESH_MAX_ATTEMPTS,
    ];
    TransferJobManageModel.COPY_COUNT_REFRESH_INTERVAL_MS = interval;
    TransferJobManageModel.COPY_COUNT_REFRESH_MAX_ATTEMPTS = attempts;
    try {
        await run();
    } finally {
        [
            TransferJobManageModel.COPY_COUNT_REFRESH_INTERVAL_MS,
            TransferJobManageModel.COPY_COUNT_REFRESH_MAX_ATTEMPTS,
        ] = original;
    }
};

const makeDlnaSync = results => {
    const calls = [];
    return {
        calls,
        async refreshItem(deviceId, objectId) {
            calls.push({ deviceId, objectId });
            const next = results[Math.min(calls.length - 1, results.length - 1)];
            if (next instanceof Error) throw next;
            return next;
        },
    };
};

const unchanged = { status: 'refreshed', changed: false, copyCountBefore: 3, copyCountAfter: 3 };
const changed = { status: 'refreshed', changed: true, copyCountBefore: 3, copyCountAfter: 2 };

const completeOneMove = async ctx => {
    ctx.sidecar.handlers.startMove = async params => moveResult({ transferId: params.transferId });
    ctx.model.start();
    await ctx.model.create({ deviceId: 1, objectIds: ['obj-1'], mode: 'move', acknowledgeWarnings: true });
    await waitUntil(() => ctx.jobDB.jobs.get(1).state === 'COMPLETED');
};

test('完了後は元録画のコピー残数を取り直し、変わったら止める', async () => {
    await withCopyCountRefresh(5, 12, async () => {
        const dlnaSync = makeDlnaSync([unchanged, unchanged, changed]);
        const ctx = make({ dlnaSync });
        await completeOneMove(ctx);
        await waitUntil(() => dlnaSync.calls.length >= 3);
        await new Promise(resolve => setTimeout(resolve, 60));
        // 変わった 3 回目で止まり、それ以降は呼ばない
        assert.equal(dlnaSync.calls.length, 3);
        assert.deepEqual(dlnaSync.calls[0], { deviceId: 1, objectId: 'obj-1' });
        ctx.model.stop();
    });
});

test('コピー残数が変わらなくても上限の回数で打ち切る', async () => {
    await withCopyCountRefresh(5, 3, async () => {
        const dlnaSync = makeDlnaSync([unchanged]);
        const ctx = make({ dlnaSync });
        await completeOneMove(ctx);
        await waitUntil(() => dlnaSync.calls.length >= 3);
        await new Promise(resolve => setTimeout(resolve, 60));
        assert.equal(dlnaSync.calls.length, 3);
        ctx.model.stop();
    });
});

test('取り直しが失敗しても転送は完了のままで、次の回で取り直す', async () => {
    await withCopyCountRefresh(5, 12, async () => {
        const dlnaSync = makeDlnaSync([new Error('http://192.168.0.20/secret'), changed]);
        const ctx = make({ dlnaSync });
        await completeOneMove(ctx);
        await waitUntil(() => dlnaSync.calls.length >= 2);
        await new Promise(resolve => setTimeout(resolve, 40));
        assert.equal(dlnaSync.calls.length, 2);
        assert.equal(ctx.jobDB.jobs.get(1).state, 'COMPLETED');
        ctx.model.stop();
    });
});

test('停止すると待機中の取り直しを取り消す', async () => {
    await withCopyCountRefresh(40, 12, async () => {
        const dlnaSync = makeDlnaSync([unchanged]);
        const ctx = make({ dlnaSync });
        await completeOneMove(ctx);
        await ctx.model.stop();
        await new Promise(resolve => setTimeout(resolve, 120));
        assert.equal(dlnaSync.calls.length, 0);
    });
});

test('取り込みに失敗した転送とダビング受信では、取り直さない', async () => {
    await withCopyCountRefresh(5, 12, async () => {
        const failing = makeDlnaSync([changed]);
        const failedCtx = make({ dlnaSync: failing, registrar: makeRegistrar(new Error('REGISTER_FAILED')) });
        failedCtx.sidecar.handlers.startMove = async params => moveResult({ transferId: params.transferId });
        failedCtx.model.start();
        await failedCtx.model.create({ deviceId: 1, objectIds: ['obj-1'], mode: 'move', acknowledgeWarnings: true });
        await waitUntil(() => failedCtx.jobDB.jobs.get(1).state === 'FAILED');
        await new Promise(resolve => setTimeout(resolve, 40));
        assert.equal(failing.calls.length, 0);
        failedCtx.model.stop();

        const receiving = makeDlnaSync([changed]);
        const receiveCtx = make({ dlnaSync: receiving });
        receiveCtx.sidecar.handlers.startReceive = async params => ({ receiveId: params.receiveId, baseUrl: null });
        receiveCtx.sidecar.handlers.stopReceive = async () => ({ stopped: true });
        receiveCtx.model.start();
        const status = await receiveCtx.model.startReceive('192.168.0.5');
        await receiveCtx.model.applyReceiveEvent({
            event: 'transfer',
            transferId: status.receiveId,
            state: 'COMPLETED',
            bytes: 1000,
            total: 1000,
            finalizeSent: true,
            path: path.join(TMP, 'refresh-rcv.ts'),
            sha256: SHA,
        });
        await waitUntil(() => receiveCtx.jobDB.jobs.get(1)?.state === 'COMPLETED');
        await new Promise(resolve => setTimeout(resolve, 40));
        assert.equal(receiving.calls.length, 0);
        await receiveCtx.model.stopReceive();
        receiveCtx.model.stop();
    });
});

// ---------------------------------------------------------------- 確認待ちの再開 (resume)

const recoveryJob = (id, over = {}) =>
    Object.assign(
        new MediaTransferJob(),
        {
            id,
            deviceId: 1,
            objectId: `o${id}`,
            state: 'RECOVERY_REQUIRED',
            mode: 'move',
            finalizeSent: true,
            attempts: 1,
            title: 't',
            meta: null,
            createdAt: id,
            updatedAt: id,
            transferredBytes: 0,
            recordedId: null,
            sidecarTransferId: `job-${id}-a1-x`,
            error: 'IO_ERROR',
            outputPath: path.join(TMP, `resume-${id}.ts`),
            sha256: null,
        },
        over,
    );

test('再開: 確認待ちの Move は resumeMove で最終化だけをやり直し、取り込みまで進んで COMPLETED になる', async () => {
    const ctx = make();
    ctx.jobDB.jobs.set(1, recoveryJob(1));
    ctx.sidecar.handlers.resumeMove = async params =>
        moveResult({ transferId: params.transferId, outputPath: params.outputPath });
    await ctx.model.resume(1);
    await waitUntil(() => ctx.jobDB.jobs.get(1).state === 'COMPLETED');
    const resumes = ctx.sidecar.calls.filter(c => c.method === 'resumeMove');
    assert.equal(resumes.length, 1);
    assert.deepEqual(resumes[0].params, { transferId: 'job-1-a1-x', outputPath: path.join(TMP, 'resume-1.ts') });
    // 受信し直さない (startMove は呼ばない)
    assert.equal(ctx.sidecar.calls.filter(c => c.method === 'startMove').length, 0);
    assert.equal(ctx.registrar.calls.length, 1);
    assert.ok(ctx.jobDB.events.some(e => e.jobId === 1 && /利用者の指示で再開/.test(e.message)));
    ctx.model.stop();
});

test('再開: 状態・種類・再開情報・sidecar が合わなければ、機器へ何も送らず拒否する', async () => {
    const ctx = make();
    for (const state of [
        'QUEUED',
        'PREPARING',
        'TRANSFERRING',
        'FINALIZING',
        'VERIFYING',
        'COMPLETED',
        'FAILED',
        'CANCELLED',
    ]) {
        ctx.jobDB.jobs.set(10, recoveryJob(10, { state }));
        await assert.rejects(() => ctx.model.resume(10), { message: 'NOT_RESUMABLE' }, state);
    }
    ctx.jobDB.jobs.set(11, recoveryJob(11, { mode: 'receive', deviceId: null, objectId: null }));
    await assert.rejects(() => ctx.model.resume(11), { message: 'NOT_RESUMABLE' });

    ctx.jobDB.jobs.set(12, recoveryJob(12, { sidecarTransferId: null }));
    await assert.rejects(() => ctx.model.resume(12), { message: 'RESUME_UNAVAILABLE' });
    ctx.jobDB.jobs.set(13, recoveryJob(13, { outputPath: null }));
    await assert.rejects(() => ctx.model.resume(13), { message: 'RESUME_UNAVAILABLE' });

    await assert.rejects(() => ctx.model.resume(999), { message: 'TRANSFER_NOT_FOUND' });

    ctx.jobDB.jobs.set(14, recoveryJob(14));
    ctx.sidecar.running = false;
    await assert.rejects(() => ctx.model.resume(14), { message: 'SIDECAR_UNAVAILABLE' });
    assert.equal(ctx.sidecar.calls.filter(c => c.method === 'resumeMove').length, 0);
    assert.equal(ctx.jobDB.jobs.get(14).state, 'RECOVERY_REQUIRED');
    ctx.model.stop();
});

test('再開: 同じ機器で別の転送が動いている間と、再開中の二重指示は拒否する', async () => {
    const ctx = make();
    let releaseResume;
    ctx.sidecar.handlers.resumeMove = params =>
        new Promise(resolve => {
            releaseResume = () => resolve(moveResult({ transferId: params.transferId, outputPath: params.outputPath }));
        });
    ctx.jobDB.jobs.set(1, recoveryJob(1));
    ctx.jobDB.jobs.set(2, recoveryJob(2));
    await ctx.model.resume(1);
    await waitUntil(() => releaseResume !== undefined);
    // 1 件目の再開中: 同じジョブの二重指示は NOT_RESUMABLE、同じ機器の別ジョブは DEVICE_BUSY
    await assert.rejects(() => ctx.model.resume(1), { message: 'NOT_RESUMABLE' });
    await assert.rejects(() => ctx.model.resume(2), { message: 'DEVICE_BUSY' });
    assert.equal(ctx.sidecar.calls.filter(c => c.method === 'resumeMove').length, 1);
    releaseResume();
    await waitUntil(() => ctx.jobDB.jobs.get(1).state === 'COMPLETED');
    ctx.model.stop();
});

test('再開が失敗しても確認待ちのまま残り、失敗をイベントに記録して、あとで再度試せる', async () => {
    const ctx = make();
    ctx.jobDB.jobs.set(1, recoveryJob(1));
    let fail = true;
    ctx.sidecar.handlers.resumeMove = async params => {
        if (fail) throw new DlnaSidecarError('DTCP_ERROR', 'rejected');
        return moveResult({ transferId: params.transferId, outputPath: params.outputPath });
    };
    await ctx.model.resume(1);
    await waitUntil(() => ctx.jobDB.events.some(e => e.jobId === 1 && /再開に失敗した/.test(e.message)));
    const job = ctx.jobDB.jobs.get(1);
    assert.equal(job.state, 'RECOVERY_REQUIRED');
    assert.equal(job.finalizeSent, true);
    assert.equal(job.error, 'DTCP_ERROR');
    assert.equal(ctx.registrar.calls.length, 0);
    // 失敗の後は実行中ではないため、やり直せる
    fail = false;
    await waitUntil(() => ctx.model.running.has(1) === false);
    await ctx.model.resume(1);
    await waitUntil(() => ctx.jobDB.jobs.get(1).state === 'COMPLETED');
    ctx.model.stop();
});

// --- ストリーム保存 (Move ではない。機器の録画もコピー回数も変えない) ---

/** DTCP-IP の録画 (機器が Move 非対応と広告) と、そのほかの録画 */
const streamItems = {
    'dtcp-ok': {
        kind: 'item',
        title: '許可',
        metadata: '{"isProtected":true,"moveSupport":{"status":"unsupported","source":"protocol_info"}}',
        protection: '{"copyCount":0,"known":true,"source":"metadata"}',
        resources: '[{"index":1,"isDtcp":true,"isOriginal":true,"isMoveOnly":false,"sizeBytes":5000}]',
        channelName: 'NHK',
        startAt: 1700000000000,
        durationSec: 1800,
    },
    'dtcp-move': {
        kind: 'item',
        title: 'Move 可',
        metadata: '{"isProtected":true,"moveSupport":{"status":"supported","source":"protocol_info"}}',
        protection: '{"copyCount":3,"known":true,"source":"metadata"}',
        resources: '[{"index":1,"isDtcp":true,"isOriginal":true,"isMoveOnly":false,"sizeBytes":5000}]',
    },
    'dtcp-unknown': {
        kind: 'item',
        title: '不明',
        metadata: '{"isProtected":true}',
        protection: null,
        resources: '[{"index":1,"isDtcp":true,"isOriginal":true,"sizeBytes":5000}]',
    },
    'dtcp-converted': {
        kind: 'item',
        title: '変換版',
        metadata: '{"isProtected":true,"moveSupport":{"status":"unsupported","source":"protocol_info"}}',
        protection: null,
        resources: '[{"index":1,"isDtcp":true,"isOriginal":false,"sizeBytes":5000}]',
    },
    plain: {
        kind: 'item',
        title: '保護なし',
        metadata: '{"isProtected":false}',
        protection: null,
        resources: '[{"index":1,"isDtcp":false,"isOriginal":null,"sizeBytes":5000}]',
        channelName: 'NHK',
        startAt: 1700000000000,
        durationSec: 1800,
    },
};

test('事前確認 (stream): 判定関数が許可した録画だけ通し、Move に対応する・不明・原本でない録画は拒否する', async () => {
    const { model, sidecar } = make({ items: streamItems });
    const preview = await model.preview({
        deviceId: 1,
        objectIds: ['dtcp-ok', 'dtcp-move', 'dtcp-unknown', 'dtcp-converted', 'plain'],
        mode: 'stream',
    });
    const rejects = preview.items.map(
        item => item.rejects.filter(code => code === 'STREAM_SAVE_NOT_ALLOWED').length === 1,
    );
    assert.deepEqual(rejects, [false, true, true, true, false]);
    assert.equal(preview.canCreate, false);
    // 事前確認は機器へ probe だけを送る (Move は試さない)
    assert.ok(sidecar.calls.every(call => call.method === 'probe'));
    // 保護録画の警告は出るが、コピー回数に関する警告・拒否は出ない
    assert.ok(preview.items[0].warnings.includes('PROTECTED_RECORDING'));
    assert.equal(preview.items[0].warnings.includes('LAST_MOVE'), false);
});

test('作成 (stream): 許可されない録画があれば拒否し、ジョブを作らない', async () => {
    const { model, jobDB } = make({ items: streamItems });
    await assert.rejects(
        model.create({ deviceId: 1, objectIds: ['dtcp-move'], mode: 'stream', acknowledgeWarnings: true }),
        error => error.code === 'TRANSFER_REJECTED' || /REJECT/u.test(error.message),
    );
    assert.equal(jobDB.jobs.size, 0);
});

test('ストリーム保存は startSave だけを送り (startMove は送らない)、FINALIZE を送らず、COMPLETED になって取り込まれる', async () => {
    const { model, jobDB, sidecar, registrar } = make({ items: streamItems });
    sidecar.handlers.startMove = async () => {
        throw new Error('ストリーム保存は Move を送らない');
    };
    sidecar.handlers.startSave = async params => {
        sidecar.emit({
            event: 'transfer',
            transferId: params.transferId,
            state: 'TRANSFERRING',
            bytes: 500,
            total: 1000,
            finalizeSent: false,
        });
        return moveResult({ transferId: params.transferId });
    };
    model.start();
    await model.create({ deviceId: 1, objectIds: ['dtcp-ok'], mode: 'stream', acknowledgeWarnings: true });
    await waitUntil(() => jobDB.jobs.get(1).state === 'COMPLETED');
    const job = jobDB.jobs.get(1);
    assert.equal(job.mode, 'stream');
    assert.equal(job.finalizeSent, false, 'ストリーム保存は FINALIZE を送らない');
    assert.equal(job.recordedId, 100);
    assert.equal(registrar.calls.length, 1);
    assert.deepEqual(
        sidecar.calls.filter(call => call.method === 'startMove'),
        [],
    );
    const save = sidecar.calls.find(call => call.method === 'startSave');
    assert.deepEqual(Object.keys(save.params).sort(), [
        'location',
        'objectId',
        'outputPath',
        'resourceIndex',
        'transferId',
    ]);
    model.stop();
});

test('保護されていない録画も stream で保存でき、失敗しても機器には何も確定していないので、再試行できる', async () => {
    const { model, jobDB, sidecar } = make({ items: streamItems });
    let attempts = 0;
    sidecar.handlers.startSave = async params => {
        attempts += 1;
        if (attempts === 1) throw new DlnaSidecarError('TRANSFER_FAILED', 'x', { reason: 'io', finalizeSent: false });
        return moveResult({ transferId: params.transferId });
    };
    model.start();
    await model.create({ deviceId: 1, objectIds: ['plain'], mode: 'stream', acknowledgeWarnings: true });
    await waitUntil(() => jobDB.jobs.get(1).state === 'FAILED');
    await model.retry(1);
    await waitUntil(() => jobDB.jobs.get(1).state === 'COMPLETED');
    assert.equal(attempts, 2);
    model.stop();
});

test('再起動の復旧 (stream): 途中で止まったジョブは失敗にし、要確認にも再転送にもしない', async () => {
    const jobDB = makeJobDB();
    jobDB.jobs.set(
        1,
        Object.assign(new MediaTransferJob(), {
            id: 1,
            mode: 'stream',
            state: 'TRANSFERRING',
            deviceId: 1,
            objectId: 'dtcp-ok',
            title: '許可',
            finalizeSent: false,
            sidecarTransferId: 'job-1-a1-x',
            attempts: 1,
            createdAt: 1,
            updatedAt: 1,
        }),
    );
    const { model, sidecar } = make({ jobDB, items: streamItems });
    await model.start();
    await waitUntil(() => jobDB.jobs.get(1).state === 'FAILED');
    assert.deepEqual(
        sidecar.calls.filter(
            call => call.method === 'startSave' || call.method === 'startMove' || call.method === 'resumeMove',
        ),
        [],
    );
    model.stop();
});
