'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const { resolveBroadcastComment } = require('../../dist/model/series/SeriesBroadcastComment');

test('the broadcast comment from the schedule is shown when the broadcast is not manually locked', () => {
    assert.equal(resolveBroadcastComment({ comment: '定刻放送', manualComment: null, manualLock: false }), '定刻放送');
    // SQLite / MySQL の真偽値は 0 / 1 で返る
    assert.equal(resolveBroadcastComment({ comment: '定刻放送', manualComment: '手動', manualLock: 0 }), '定刻放送');
});

test('a manually locked broadcast shows its manual comment instead of the schedule comment', () => {
    assert.equal(resolveBroadcastComment({ comment: '定刻放送', manualComment: '手動のメモ', manualLock: true }), '手動のメモ');
    assert.equal(resolveBroadcastComment({ comment: '定刻放送', manualComment: '手動のメモ', manualLock: 1 }), '手動のメモ');
});

test('an empty or missing comment is shown as null', () => {
    assert.equal(resolveBroadcastComment({ comment: null, manualComment: null, manualLock: false }), null);
    assert.equal(resolveBroadcastComment({ comment: '', manualComment: null, manualLock: false }), null);
    // 手動確定でも手動コメントが空なら放送予定の値へ戻す
    assert.equal(resolveBroadcastComment({ comment: '定刻放送', manualComment: '', manualLock: true }), '定刻放送');
    assert.equal(resolveBroadcastComment({ comment: null, manualComment: null, manualLock: true }), null);
});
