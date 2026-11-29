'use strict';
require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const { resolveEpisodeDisplayTitle } = require('../../dist/model/series/SeriesEpisodeTitle');

test('放送回のサブタイトルを話数共通のタイトルより優先する', () => {
    assert.equal(resolveEpisodeDisplayTitle('放送回', '話共通'), '放送回');
});

test('放送回のサブタイトルが無ければ話数共通のタイトルを使う', () => {
    assert.equal(resolveEpisodeDisplayTitle(null, '話共通'), '話共通');
    assert.equal(resolveEpisodeDisplayTitle(undefined, '話共通'), '話共通');
    assert.equal(resolveEpisodeDisplayTitle('', '話共通'), '話共通');
});

test('空文字・空白だけ・改行だけは無いものとして扱う', () => {
    assert.equal(resolveEpisodeDisplayTitle('   ', '話共通'), '話共通');
    assert.equal(resolveEpisodeDisplayTitle('\n\t', '話共通'), '話共通');
    assert.equal(resolveEpisodeDisplayTitle('  ', '  '), null);
    assert.equal(resolveEpisodeDisplayTitle(null, ''), null);
});

test('両方とも無ければ null', () => {
    assert.equal(resolveEpisodeDisplayTitle(null, null), null);
    assert.equal(resolveEpisodeDisplayTitle(undefined, undefined), null);
});

test('返す値は前後の空白を除いた文字列', () => {
    assert.equal(resolveEpisodeDisplayTitle('  サブ  ', null), 'サブ');
    assert.equal(resolveEpisodeDisplayTitle(null, ' 話共通 '), '話共通');
});
