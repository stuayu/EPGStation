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
        const stream = await creator.getStream({ id: 1, channelId: 678, programId: scenario.programId, isConflict: true, endAt: Date.now() + 10000 }, signal);
        assert.deepEqual(selections, [{ channelId: 678, purpose: 'record' }]);
        assert.deepEqual(calls, [{ ...(scenario.method === 'getProgramStream' ? { programId: 123 } : { channelId: 678 }), decode: true, priority: 4, ...(scenario.shared ? {} : { signal }), purpose: 'record' }]);
        stream.destroy();
        upstream.destroy();
    });
}
