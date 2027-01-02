'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const LiveStreamBaseModel = require('../../dist/model/service/stream/base/LiveStreamBaseModel').default;
const HLSMemoryStoreModel = require('../../dist/model/service/stream/util/HLSMemoryStoreModel').default;
const streamLog = { info() {}, warn() {}, error() {}, debug() {} };

test('複数音声ライブは全 rendition の init と最初の完成セグメントが揃って有効になる', () => {
    const store = new HLSMemoryStoreModel({ getLogger: () => ({ stream: streamLog }) });
    const live = Object.create(LiveStreamBaseModel.prototype);
    let enabled = false;
    Object.assign(live, {
        streamProcess: { stdout: { pipe() {} } }, log: { stream: streamLog }, hlsMemoryStore: store,
        startInitialHlsOutputWarningTimer() {}, markInitialHlsOutput() {}, aribId3Extractor: null,
        isEnable: () => enabled, markEnable: () => { enabled = true; },
    });
    live.startMemoryHLSPackaging(1);
    const packager = live.fmp4Packager;
    try {
        packager.emit('multiTrack', ['video', 'audio0', 'audio1']);
        for (const role of ['video', 'audio0', 'audio1']) packager.emit('trackInit', role, Buffer.from('init'));
        packager.emit('trackSegment', 'video', { data: Buffer.from('v'), duration: 1.067 });
        assert.equal(enabled, false, '映像だけでは開始しない');
        packager.emit('trackSegment', 'audio0', { data: Buffer.from('a0'), duration: 1.067 });
        assert.equal(enabled, false, '選択可能な副音声も待つ');
        packager.emit('trackSegment', 'audio1', { data: Buffer.from('a1'), duration: 1.067 });
        assert.equal(enabled, true);
    } finally {
        packager.destroy();
        for (const role of [undefined, 'v', 'a0', 'a1']) store.delete(1, role);
    }
});
