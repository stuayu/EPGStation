'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const EventSetter = require('../../dist/model/event/EventSetter').default;

test('outbox を使わない録画完了だけ、従来の指定でエンコードを依頼する', async () => {
    for (const direct of [true, false]) {
        let finish;
        const requests = [];
        const noop = new Proxy({}, { get: () => () => {} });
        const events = new Proxy({}, { get: (_t, key) => (key === 'setFinishRecording' ? f => (finish = f) : () => {}) });
        const fields = Object.assign(Object.create(EventSetter.prototype), {
            log: { system: { info() {}, debug() {}, warn() {}, error() {}, fatal() {} } },
            recordingEvent: events,
            thumbnailManage: { add() {}, addSceneTile() {} },
            cmDetectionManage: { add() {} },
            notification: { dispatch: async () => {} },
            seriesResolver: { resolve: async () => {} },
            ipc: { setDirectEncode: job => requests.push(job), notifyClient() {} },
            config: { recorded: [{ name: 'A' }] },
        });
        const setter = new Proxy(fields, { get: (t, k, r) => (k in t ? Reflect.get(t, k, r) : noop) });
        setter.queueSeriesRepair = () => {};
        setter.setTag = async () => {};
        setter.set();
        await finish(
            { id: 1, ruleId: 2, encodeMode1: 'qa', encodeMode2: null, encodeMode3: null, encodeDirectory1: null,
                encodeParentDirectoryName1: null, isDeleteOriginalAfterEncode: true, tags: null },
            { id: 5, recordingStatus: 'completed', videoFiles: [{ id: 6, parentDirectoryName: 'A' }], directAutoEncode: direct },
            false,
        );
        assert.deepEqual(requests, direct ? [{ recordedId: 5, sourceVideoFileId: 6, parentDir: 'A', directory: undefined, mode: 'qa', removeOriginal: true }] : []);
    }
});
