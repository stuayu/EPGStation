'use strict';
const assert = require('node:assert/strict');
const { PassThrough } = require('node:stream');
const test = require('node:test');
require('reflect-metadata');
const RecordingStreamCreator = require('../../dist/model/operator/recording/RecordingStreamCreator').default;

for (const scenario of [
    { name: '番組ストリーム', programId: 123, recording: { programStreamMode: 'program' }, method: 'getProgramStream' },
    { name: '番組予約の非共有サービスストリーム', programId: 123, recording: { shareUpstreamStream: false }, method: 'getServiceStream' },
    { name: '時刻指定の非共有サービスストリーム', programId: null, recording: { shareUpstreamStream: false }, method: 'getServiceStream' },
    { name: '共有サービスストリーム', programId: null, recording: {}, method: 'getServiceStream', shared: true },
]) {
    test(`${scenario.name} は Router が選択した Provider に要求を渡す`, async () => {
        const calls = [];
        const upstream = new PassThrough();
        const provider = { [scenario.method]: async req => { calls.push(req); return upstream; } };
        const selections = [];
        const router = { selectForStream: (channelId, purpose) => { selections.push({ channelId, purpose }); return [provider]; }, selectPrimaryForStream(channelId, purpose) { return this.selectForStream(channelId, purpose)[0]; } };
        const log = { info() {}, error() {}, debug() {}, warn() {} };
        const creator = new RecordingStreamCreator(
            { getLogger: () => ({ system: log }) },
            { getConfig: () => ({ recPriority: 9, conflictPriority: 4, recording: scenario.recording }) },
            { getClient: () => { throw new Error('stream must use provider'); } },
            router,
        );
        const signal = new AbortController().signal;
        const stream = await creator.getStream({ id: 1, channelId: 678, programId: scenario.programId, isConflict: true, endAt: Date.now() + 10000, recordAllServices: false }, signal);
        assert.deepEqual(selections, [{ channelId: 678, purpose: 'record' }]);
        assert.deepEqual(calls, [{ ...(scenario.method === 'getProgramStream' ? { programId: 123 } : { channelId: 678 }), decode: true, priority: 4, ...(scenario.shared ? {} : { signal }), purpose: 'record' }]);
        stream.destroy();
        upstream.destroy();
    });
}

test('全サービス予約は service ID が異なっても同じ物理チャンネルと priority なら共有する', async () => {
    const calls = [];
    const upstream = new PassThrough();
    const provider = {
        id: 'default',
        capabilities: { channelStream: true },
        getChannelStream: async req => { calls.push(req); return upstream; },
    };
    const router = {
        hasAdditionalBackends: () => false,
        selectPrimaryForStream: () => provider,
        selectForStream: () => [provider],
    };
    const log = { info() {}, error() {}, debug() {}, warn() {} };
    const creator = new RecordingStreamCreator(
        { getLogger: () => ({ system: log }) },
        { getConfig: () => ({ recPriority: 9, conflictPriority: 4, recording: {} }) },
        { getClient: () => { throw new Error('stream must use provider'); } },
        router,
    );
    const reserve = (id, channelId, priority) => ({
        id,
        channelId,
        channelType: 'GR',
        channel: '27',
        programId: 101,
        isConflict: false,
        endAt: Date.now() + 10000,
        priority,
        recordAllServices: true,
    });
    const main = await creator.getStream(reserve(1, 101, 3));
    const sub = await creator.getStream(reserve(2, 102, 3));
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0], {
        channelType: 'GR',
        channel: '27',
        decode: true,
        priority: 9,
        purpose: 'record',
    });
    assert.notEqual(main, sub);
    main.destroy();
    sub.destroy();
    upstream.destroy();
});

test('全サービス予約でも priority が違う物理チャンネル上流は混ぜない', async () => {
    let openCount = 0;
    const provider = {
        id: 'default',
        capabilities: { channelStream: true },
        getChannelStream: async () => { openCount++; return new PassThrough(); },
    };
    const creator = new RecordingStreamCreator(
        { getLogger: () => ({ system: { info() {}, error() {}, debug() {}, warn() {} } }) },
        { getConfig: () => ({ recPriority: 9, conflictPriority: 4, recording: {} }) },
        { getClient: () => { throw new Error('stream must use provider'); } },
        { selectPrimaryForStream: () => provider },
    );
    const reserve = (id, channelId, priority) => ({
        id,
        channelId,
        channelType: 'GR',
        channel: '27',
        programId: 101,
        isConflict: false,
        endAt: Date.now() + 10000,
        priority,
        recordAllServices: true,
    });
    const first = await creator.getStream(reserve(1, 101, 1));
    const second = await creator.getStream(reserve(2, 102, 5));
    assert.equal(openCount, 2);
    first.destroy();
    second.destroy();
});
