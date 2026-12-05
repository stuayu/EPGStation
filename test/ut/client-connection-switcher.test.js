'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const { loadClientTs } = require('../support/clientTsLoader');

const util = loadClientTs(path.resolve(__dirname, '../../client/src/util/ConnectionSwitcherUtil.ts'));
const profile = (id, selected = false) => ({ id, name: id, url: `https://${id}.example.com`, selected });

test('接続先が 0 件・1 件のときは切り替えを出さず、2 件以上で出す', () => {
    assert.equal(util.shouldShowConnectionSwitcher([]), false);
    assert.equal(util.shouldShowConnectionSwitcher([profile('a', true)]), false);
    assert.equal(util.shouldShowConnectionSwitcher([profile('a', true), profile('b')]), true);
    assert.equal(util.shouldShowConnectionSwitcher([profile('a'), profile('b'), profile('c', true)]), true);
});

test('ネイティブの応答を整える: 不正な項目は除き、名前が空なら URL を表示名にする', () => {
    const result = util.normalizeConnectionProfiles([
        { id: 'a', name: ' 自宅 ', url: 'https://a.example.com', selected: true },
        { id: 'b', name: '   ', url: 'https://b.example.com', selected: false },
        { id: '', name: 'x', url: 'https://x' },
        { name: 'no id' },
        null,
        'text',
        { id: 'c', name: 'C', url: 5, selected: 'yes' },
    ]);
    assert.deepEqual(result, [
        { id: 'a', name: '自宅', url: 'https://a.example.com', selected: true },
        { id: 'b', name: 'https://b.example.com', url: 'https://b.example.com', selected: false },
        { id: 'c', name: 'C', url: '', selected: false },
    ]);
});

test('ネイティブの応答が配列でなければ空 (切り替えを出さないだけで、画面は使える)', () => {
    for (const value of [undefined, null, {}, 'x', 5]) {
        assert.deepEqual(util.normalizeConnectionProfiles(value), []);
    }
});
