'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const RecorderModel = require('../../dist/model/operator/recording/RecorderModel').default;

function createRecorded(name, halfWidthName, program = null) {
    return RecorderModel.prototype.createRecorded.call({
        recordedId: null,
        isRecording: false,
        reserve: {
            id: 1, ruleId: null, programId: null, channelId: 1,
            startAt: 1000, endAt: 2000, isTimeSpecified: true,
            name, halfWidthName,
        },
        channelDB: { findId: async () => null },
        getTimingConfig: () => ({ startMarginMs: 0, endMarginMs: 0 }),
        programDB: { findChannelIdAndTime: async () => program },
        dropLogFileId: null,
        log: { system: { warn() {} } },
    });
}
test('時刻指定予約の番組情報がない場合は予約名を保持する', async () => {
    const r = await createRecorded('テスト番組Ａ', 'テスト番組A');
    assert.equal(r.name, 'テスト番組Ａ');
    assert.equal(r.halfWidthName, 'テスト番組A');
});
test('半角名がない場合は予約名を保持する', async () => {
    const r = await createRecorded('合成番組', null);
    assert.equal(r.name, '合成番組');
    assert.equal(r.halfWidthName, '合成番組');
});
test('予約名もない場合は空文字を使用する', async () => {
    const r = await createRecorded(null, null);
    assert.equal(r.name, '');
    assert.equal(r.halfWidthName, '');
});
test('番組情報がある場合は従来どおり番組名を使用する', async () => {
    const r = await createRecorded('予約名', '予約名', { name: '番組名Ａ', halfWidthName: '番組名A' });
    assert.equal(r.name, '番組名Ａ');
    assert.equal(r.halfWidthName, '番組名A');
});
