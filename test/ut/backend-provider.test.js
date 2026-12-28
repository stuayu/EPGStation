'use strict';
require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const Provider = require('../../dist/model/backend/MirakurunBackendProvider').default;
const Registry = require('../../dist/model/backend/BackendRegistry').default;
const Router = require('../../dist/model/backend/BackendRouter').default;

test('ストリーム要求の優先度と信号を個別に渡し共有 priority を変更しない', async () => {
    const calls = [];
    const output = {};
    const client = {
        priority: 87,
        getServiceStream: async options => { calls.push(['service', options]); return output; },
        getProgramStream: async options => { calls.push(['program', options]); return output; },
    };
    const provider = new Provider({ getClient: () => client }, { getConfig: () => ({}) });
    const signal = new AbortController().signal;
    assert.equal(await provider.getServiceStream({ channelId: 123, priority: 4, decode: true, signal, purpose: 'live' }), output);
    assert.equal(await provider.getProgramStream({ programId: 456, priority: -3, decode: false, signal, purpose: 'record' }), output);
    assert.deepEqual(calls, [
        ['service', { id: 123, priority: 4, decode: true, signal }],
        ['program', { id: 456, priority: -3, decode: false, signal }],
    ]);
    assert.equal(client.priority, 87);
});

test('既定 provider の種類と能力は設定を反映する', () => {
    const config = {};
    const provider = new Provider({}, { getConfig: () => config });
    assert.equal(provider.id, 'default');
    assert.equal(provider.kind, 'mirakurun');
    config.tunerServerType = 'mirakc';
    assert.equal(provider.kind, 'mirakc');
    assert.deepEqual(provider.capabilities, { live: true, record: true, epg: true, tuners: true, logo: true, channelStream: true });
});

test('EPG とサービス、チューナー、状態、ロゴの取得をクライアントへ委譲する', async () => {
    const calls = [];
    const client = {};
    for (const method of ['getPrograms', 'getServices', 'getTuners', 'getStatus', 'getLogoImage']) {
        client[method] = async (...args) => { calls.push([method, ...args]); return method; };
    }
    const provider = new Provider({ getClient: () => client }, {});
    assert.equal(await provider.getPrograms({ networkId: 1 }), 'getPrograms');
    assert.equal(await provider.getServices({ name: 'test' }), 'getServices');
    assert.equal(await provider.getTuners(), 'getTuners');
    assert.equal(await provider.getStatus(), 'getStatus');
    assert.equal(await provider.getLogoImage(123), 'getLogoImage');
    assert.deepEqual(calls, [
        ['getPrograms', { networkId: 1 }], ['getServices', { name: 'test' }],
        ['getTuners'], ['getStatus'], ['getLogoImage', 123],
    ]);
});

test('レジストリとルーターは用途にかかわらず default を返す', () => {
    const provider = { id: 'default' };
    const registry = new Registry([provider]);
    const router = new Router(registry);
    assert.deepEqual(registry.getAll(), [provider]);
    assert.equal(registry.get('default'), provider);
    assert.equal(registry.get('absent'), undefined);
    for (const purpose of ['live', 'record', 'data-broadcasting']) {
        assert.deepEqual(router.selectForStream(123, purpose), [provider]);
        assert.equal(router.selectPrimaryForStream(123, purpose), provider);
    }
    assert.throws(() => new Registry([provider, provider]), /BackendIdIsDuplicated/);
    const empty = new Router(new Registry([]));
    assert.deepEqual(empty.selectForStream(123, 'live'), []);
    assert.throws(() => empty.selectPrimaryForStream(123, 'live'), /BackendIsNotAvailable/);
});

test('実際の Mirakurun クライアントは要求ごとの priority を送信オプションに使う', async () => {
    const Mirakurun = require('mirakurun').Client;
    const client = new Mirakurun();
    client.priority = 91;
    const calls = [];
    client.call = async (...args) => { calls.push(args); return {}; };
    const provider = new Provider({ getClient: () => client }, { getConfig: () => ({}) });
    const signal = new AbortController().signal;
    await provider.getServiceStream({ channelId: 15, priority: 2, decode: true, signal, purpose: 'live' });
    await provider.getProgramStream({ programId: 16, priority: 7, decode: false, signal, purpose: 'record' });
    assert.deepEqual(calls, [
        ['getServiceStream', { id: 15, decode: 1 }, { priority: 2, signal }],
        ['getProgramStream', { id: 16, decode: 0 }, { priority: 7, signal }],
    ]);
    assert.equal(client.priority, 91);
});
