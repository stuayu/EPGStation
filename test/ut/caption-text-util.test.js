'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {
    decodeAribCaptionText,
    parseAssCaptionCues,
    quoteFtsPhrase,
} = require('../../dist/model/recorded/caption/CaptionTextUtil');

test('ARIB 字幕の見本バイト列を日本語へ変換する', () => {
    // ESC $ B + JIS X 0208 「日本」
    assert.equal(decodeAribCaptionText(Buffer.from([0x1b, 0x24, 0x42, 0x46, 0x7c, 0x4b, 0x5c])), '日本');
});

test('空の字幕文字列は空文字列を返す', () => {
    assert.equal(decodeAribCaptionText(Buffer.alloc(0)), '');
});

test('DRCS の見本バイト列は未対応文字の印を残す', () => {
    assert.equal(decodeAribCaptionText(Buffer.from([0x1b, 0x24, 0x28, 0x20, 0x40])), '〓');
});

test('ASS の字幕キューからミリ秒位置と本文を取り出す', () => {
    const cues = parseAssCaptionCues(
        '[Events]\nDialogue: 0,0:01:02.34,0:01:04.00,Default,,0,0,0,,{\\i1}こんにちは\\N世界',
    );
    assert.deepEqual(cues, [{ positionMs: 62340, text: 'こんにちは 世界' }]);
});

test('ASS に含まれる置換文字と外字領域を〓にする', () => {
    const cues = parseAssCaptionCues('Dialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,A\uFFFD\uE000B');
    assert.deepEqual(cues, [{ positionMs: 1000, text: 'A〓〓B' }]);
});

test('FTS 検索語をフレーズとして引用する', () => {
    assert.equal(quoteFtsPhrase('a" OR *'), '"a"" OR *"');
});
