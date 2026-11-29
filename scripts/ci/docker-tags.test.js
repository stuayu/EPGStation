'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { tags } = require('./docker-tags');
const versions = require('./release-version');

const current = '3.0.0-stuayu-241001';

test('main は両 distro と共通タグを生成する', () => {
    assert.deepEqual(tags('main', [], versions), { debian: ['main-debian', 'main'], alpine: ['main-alpine'] });
});
test('全タグを判定し、最大の正式版だけ共通タグを更新する', () => {
    assert.deepEqual(tags(current, ['2.0.0-stuayu', '4.0.0-stuayu-rc', 'v9.0.0'], versions),
        { debian: [`${current}-debian`, current, 'debian', 'latest'], alpine: [`${current}-alpine`, 'alpine'] });
    assert.deepEqual(tags(current, ['2.0.0-stuayu', '4.0.0-stuayu'], versions),
        { debian: [`${current}-debian`, current], alpine: [`${current}-alpine`] });
});
test('プレリリースと不正入力', () => {
    const rc = '3.0.0-stuayu-rc';
    assert.deepEqual(tags(rc, [], versions), { debian: [`${rc}-debian`, rc], alpine: [`${rc}-alpine`] });
    assert.throws(() => tags('v3.0.0', [], versions));
    assert.throws(() => tags(current, {}, versions));
});
