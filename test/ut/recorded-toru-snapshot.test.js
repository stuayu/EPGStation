'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const RecordedItemUtil = require('../../dist/model/api/RecordedItemUtil').default;

const recorded = overrides => Object.assign({
    id: 1, channelId: 2, startAt: 100, endAt: 200, name: 'recording', halfWidthName: 'recording',
    isRecording: false, isProtected: false, isEncoding: false, programId: 3, ruleId: null,
    toruCount: null, toruHighlightBase: null, toruCapturedAt: null,
}, overrides);

test('録画項目はトル数 0 を保持し、未取得値は API から省略する', () => {
    const util = new RecordedItemUtil();
    const acquired = util.convertRecordedToRecordedItem(recorded({ toruCount: 0, toruHighlightBase: 4, toruCapturedAt: 123 }), false);
    assert.equal(acquired.toruCount, 0);
    assert.equal(acquired.toruHighlightBase, 4);
    assert.equal(acquired.toruCapturedAt, 123);

    const missing = util.convertRecordedToRecordedItem(recorded(), false);
    assert.equal(Object.hasOwn(missing, 'toruCount'), false);
    assert.equal(Object.hasOwn(missing, 'toruHighlightBase'), false);
    assert.equal(Object.hasOwn(missing, 'toruCapturedAt'), false);
});
