'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { classify, compare } = require('../../scripts/ci/release-version');
const version = require('../../dist/util/VersionUtil');

test('フォーク版と rc を区別し不正なタグを拒否する', () => {
    assert.deepEqual(classify('2.17.0-stuayu-261013'), { valid: true, prerelease: false });
    assert.deepEqual(classify('2.17.0-stuayu-261013-rc.1'), { valid: true, prerelease: true });
    assert.equal(classify('2.17.0-stuayu-alpha-beta-rc').prerelease, true);
    for (const tag of ['v2.17.0', '2.17-stuayu', '2.17.0-stuayu-foo', '2.17.0-stuayu-rc;echo']) {
        assert.equal(classify(tag).valid, false, tag);
    }
});

test('バージョン比較とプレリリース判定は VersionUtil と一致する', () => {
    const tags = ['2.14.0-stuayu', '2.14.0-stuayu-260727', '2.14.0-stuayu-260728', '2.14.0-stuayu-rc.1', '2.14.0-stuayu-260727-rc.2', '2.15.0-stuayu'];
    for (const a of tags) {
        assert.equal(classify(a).prerelease, version.isPrereleaseVersion(a), a);
        for (const b of tags) assert.equal(compare(a, b), version.compareVersions(a, b), `${a} ${b}`);
    }
    assert.throws(() => compare('invalid', tags[0]));
});
