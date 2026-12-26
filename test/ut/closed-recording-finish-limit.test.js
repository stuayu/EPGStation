'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const RecorderModel = require('../../dist/model/operator/recording/RecorderModel').default;

test('録画完了の確定が失敗し続けても、要確認にして録画を閉じる', async () => {
    const calls = [];
    let attempts = 0;
    const recorder = Object.create(RecorderModel.prototype);
    Object.assign(recorder, {
        log: { system: { info() {}, warn() {}, error() {} } },
        recordedDB: {
            finishWithAutoEncode: async () => {
                attempts++;
                throw Error('permanent');
            },
            holdAutoEncodeForReview: async input => calls.push(['review', input.recordedId]),
            removeRecording: async id => calls.push(['remove', id]),
            updateRecordingResult: async (id, values) => calls.push(['result', id, values.recordingStatus]),
        },
    });
    recorder.waitClosedAutoRetry = async () => {
        if (attempts > 100) throw Error('unbounded retry');
    };
    await recorder.commitClosedAutoRecording({ recordedId: 7, status: 'completed', endReason: 'scheduled-end' });
    assert.ok(attempts > 6 && attempts <= 20, String(attempts));
    assert.deepEqual(calls, [['review', 7], ['remove', 7], ['result', 7, 'completed']]);
});
