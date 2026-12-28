'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const MirakurunBackendProvider = require('../../dist/model/backend/MirakurunBackendProvider').default;

test('物理チャンネル stream は service stream と別の Mirakurun API を呼び出す', async () => {
    const fakeTs = Buffer.concat([Buffer.from([0x47]), Buffer.alloc(187), Buffer.from([0x47]), Buffer.alloc(187)]);
    let request;
    const provider = new MirakurunBackendProvider(
        { getClient: () => ({ getChannelStream: async option => { request = option; return fakeTs; } }) },
        { getConfig: () => ({ tunerServerType: 'mirakurun' }) },
    );
    const signal = new AbortController().signal;
    const result = await provider.getChannelStream({ channelType: 'GR', channel: '27', priority: 5, decode: true, signal, purpose: 'record' });
    assert.equal(result, fakeTs);
    assert.deepEqual(request, { type: 'GR', channel: '27', decode: true, priority: 5, signal });
    assert.equal(provider.capabilities.channelStream, true);
});
