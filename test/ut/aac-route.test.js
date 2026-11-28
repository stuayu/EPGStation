'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { PassThrough, Writable } = require('node:stream');
const container = require('../../dist/model/ModelContainer').default;
const live = require('../../dist/model/service/api/streams/live/{channelId}/aac').get;
const recorded = require('../../dist/model/service/api/streams/recorded/{videoFileId}/aac').get;

function response() {
    const res = new Writable({ write(_chunk, _encoding, cb) { cb(); } });
    res.setHeader = (name, value) => { res.header = [name, value]; };
    res.status = code => { res.statusCode = code; return res; };
    res.json = value => { res.body = value; return res; };
    return res;
}

test('AAC ルートは音声設定を渡し、終了時に配信を停止する', async () => {
    const original = container.get;
    const stops = [];
    const inputs = [];
    const streams = [];
    const start = async option => {
        inputs.push(option);
        const stream = new PassThrough();
        streams.push(stream);
        return { streamId: inputs.length, stream };
    };
    container.get = () => ({ startLiveAacStream: start, startRecordedAacStream: start, stop: async id => stops.push(id), keep() {} });
    try {
        const liveRes = response();
        await live({ params: { channelId: '5' }, query: { audioTrack: 'sub', bitrate: '128' } }, liveRes);
        assert.deepEqual(inputs[0], { channelId: 5, audioTrack: 'sub', bitrate: 128 });
        assert.deepEqual(liveRes.header, ['Content-Type', 'audio/aac']);
        liveRes.destroy();
        const recordedRes = response();
        await recorded({ params: { videoFileId: '7' }, query: { ss: '13.9' } }, recordedRes);
        assert.deepEqual(inputs[1], { videoFileId: 7, playPosition: 13, audioTrack: undefined, bitrate: undefined });
        streams[1].end();
        await new Promise(resolve => recordedRes.once('finish', resolve));
        await new Promise(resolve => setImmediate(resolve));
        assert.deepEqual(stops.sort(), [1, 2]);
        for (const stream of streams) stream.destroy();
    } finally { container.get = original; }
});

test('AAC は全音声と未対応ビットレートを拒否する', async () => {
    const original = container.get;
    container.get = () => ({});
    try {
        for (const query of [{ audioTrack: 'all' }, { bitrate: '100' }]) {
            const res = response();
            await live({ params: { channelId: '1' }, query }, res);
            assert.equal(res.statusCode, 400);
        }
    } finally { container.get = original; }
});
