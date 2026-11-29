'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const yaml = require('js-yaml');
const { loadClientTs } = require('../support/clientTsLoader');

// 画面の API モデルは inversify の注入付きクラス。デコレータを有効にして読み、repository をスタブで差し替える
const { default: TransferApiModel } = loadClientTs(
    path.resolve(__dirname, '../../client/src/model/api/transfer/TransferApiModel.ts'),
    { experimentalDecorators: true },
);
const { default: DlnaApiModel } = loadClientTs(path.resolve(__dirname, '../../client/src/model/api/dlna/DlnaApiModel.ts'), {
    experimentalDecorators: true,
});

const createRepository = (data = {}) => {
    const calls = [];
    const respond = (method, url, body, config) => {
        calls.push({ method, url, body, config });
        return { data };
    };

    return {
        calls,
        get: (url, config) => Promise.resolve(respond('GET', url, undefined, config)),
        post: (url, body, config) => Promise.resolve(respond('POST', url, body, config)),
        delete: (url, config) => Promise.resolve(respond('DELETE', url, undefined, config)),
        put: (url, body, config) => Promise.resolve(respond('PUT', url, body, config)),
        getText: (url, config) => Promise.resolve(respond('GET', url, undefined, config)),
    };
};

const apiYaml = yaml.load(fs.readFileSync(path.resolve(__dirname, '../../api.yml'), 'utf8'));

/**
 * 画面が呼んだパスがサーバの api.yml に同じ method で定義されていることを確かめる (パス・method の食い違いを防ぐ)
 * @param {string} method
 * @param {string} url 画面が渡した URL (/transfers/12/cancel など)
 */
const assertDefinedInApiYaml = (method, url) => {
    const template = url.replace(/\/(\d+)(?=\/|$)/u, '/{id}');
    const operation = apiYaml.paths[template];
    assert.ok(operation, `api.yml に ${template} が無い`);
    assert.ok(operation[method.toLowerCase()], `api.yml の ${template} に ${method} が無い`);
};

test('一覧は state を繰り返して送り、絞り込みが無ければ state を付けない', async () => {
    const repository = createRepository({ total: 0, items: [] });
    const model = new TransferApiModel(repository);

    await model.list({ states: ['QUEUED', 'FAILED'], offset: 50, limit: 50 });
    await model.list({ states: null, offset: 0, limit: 50 });

    const [filtered, all] = repository.calls;
    assert.equal(filtered.method, 'GET');
    assert.equal(filtered.url, '/transfers');
    assert.deepEqual(filtered.config.params, { offset: 50, limit: 50, state: ['QUEUED', 'FAILED'] });
    assert.deepEqual(filtered.config.paramsSerializer, { indexes: null }, 'state[]= にならず state=A&state=B で送る');
    assert.deepEqual(all.config.params, { offset: 0, limit: 50 });
    assertDefinedInApiYaml('GET', '/transfers');
});

test('詳細・事前確認・作成・取消・再試行は api.yml のパスと method で呼ぶ', async () => {
    const repository = createRepository({});
    const model = new TransferApiModel(repository);
    const previewInput = { deviceId: 3, objectIds: ['o1'], mode: 'move', resourceIndex: 2 };
    const createInput = { ...previewInput, acknowledgeWarnings: true };

    await model.get(12);
    await model.preview(previewInput);
    await model.create(createInput);
    await model.cancel(12);
    await model.retry(12);

    assert.deepEqual(
        repository.calls.map(call => [call.method, call.url]),
        [
            ['GET', '/transfers/12'],
            ['POST', '/transfers/preview'],
            ['POST', '/transfers'],
            ['POST', '/transfers/12/cancel'],
            ['POST', '/transfers/12/retry'],
        ],
    );
    assert.deepEqual(repository.calls[1].body, previewInput);
    assert.deepEqual(repository.calls[2].body, createInput);
    for (const call of repository.calls) {
        assertDefinedInApiYaml(call.method, call.url);
    }
});

test('手動解決は action を body で送る (complete / fail)', async () => {
    const repository = createRepository({});
    const model = new TransferApiModel(repository);

    await model.resolve(7, 'complete');
    await model.resolve(7, 'fail');

    assert.deepEqual(repository.calls.map(call => [call.url, call.body]), [
        ['/transfers/7/resolve', { action: 'complete' }],
        ['/transfers/7/resolve', { action: 'fail' }],
    ]);
    assertDefinedInApiYaml('POST', '/transfers/7/resolve');
});

test('ダビング受信は start / stop / status を api.yml のパスで呼ぶ (停止は DELETE ではなく POST)', async () => {
    const repository = createRepository({ stopped: true });
    const model = new TransferApiModel(repository);

    await model.startReceive({ interface: '192.168.0.10' });
    await model.stopReceive();
    await model.getReceiveStatus();

    assert.deepEqual(
        repository.calls.map(call => [call.method, call.url]),
        [
            ['POST', '/transfers/receive/start'],
            ['POST', '/transfers/receive/stop'],
            ['GET', '/transfers/receive/status'],
        ],
    );
    assert.deepEqual(repository.calls[0].body, { interface: '192.168.0.10' });
    for (const call of repository.calls) {
        assertDefinedInApiYaml(call.method, call.url);
    }
});

test('DLNA の状態は GET /dlna/status を呼び、応答 (capability を含む) をそのまま返す', async () => {
    const status = {
        enabled: true,
        state: 'running',
        capability: { dtcpSink: true, dtcpSinkReason: null, dtcpSource: false, dtcpSourceReason: null },
    };
    const repository = createRepository(status);
    const model = new DlnaApiModel(repository);

    assert.deepEqual(await model.getStatus(), status);
    assert.deepEqual(repository.calls.map(call => [call.method, call.url]), [['GET', '/dlna/status']]);
    assertDefinedInApiYaml('GET', '/dlna/status');
});
