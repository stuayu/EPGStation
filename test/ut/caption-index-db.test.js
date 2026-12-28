'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {
    deleteCaptionCues,
    initializeCaptionIndexDB,
    replaceCaptionCues,
    sampleCaptionCues,
    searchCaptionCues,
} = require('../../dist/model/recorded/caption/CaptionIndexDB');

test('字幕索引は trigram 検索・短語 LIKE・録画単位削除を扱う', t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epg-c3-caption-'));
    const file = path.join(dir, 'caption-index.sqlite');
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

    initializeCaptionIndexDB(file);
    replaceCaptionCues(
        11,
        [
            { positionMs: 1000, text: '銀河鉄道の夜です' },
            { positionMs: 2000, text: 'A" OR * はただの字幕です' },
        ],
        file,
    );
    replaceCaptionCues(12, [{ positionMs: 500, text: '銀河鉄道が走る' }], file);

    assert.deepEqual(sampleCaptionCues(11, 100, 10, file), [
        { positionMs: 1000, text: '銀河鉄道の夜です' },
        { positionMs: 2000, text: 'A" OR * はただの字幕です' },
    ]);
    assert.deepEqual(sampleCaptionCues(12, 3, 10, file), [{ positionMs: 500, text: '銀河鉄' }]);
    assert.deepEqual(sampleCaptionCues(99, 100, 10, file), []);

    assert.deepEqual(searchCaptionCues('銀河鉄', { limit: 10 }, file), [
        { recordedId: 11, positionMs: 1000, text: '銀河鉄道の夜です' },
        { recordedId: 12, positionMs: 500, text: '銀河鉄道が走る' },
    ]);
    assert.deepEqual(searchCaptionCues('夜', { recordedId: 11, limit: 10 }, file), [
        { recordedId: 11, positionMs: 1000, text: '銀河鉄道の夜です' },
    ]);
    assert.deepEqual(searchCaptionCues('" OR *', { limit: 10 }, file), [
        { recordedId: 11, positionMs: 2000, text: 'A" OR * はただの字幕です' },
    ]);

    deleteCaptionCues(11, file);
    assert.deepEqual(searchCaptionCues('銀河鉄', { limit: 10 }, file), [
        { recordedId: 12, positionMs: 500, text: '銀河鉄道が走る' },
    ]);
});
