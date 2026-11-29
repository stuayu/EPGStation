'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { checkReleaseTag } = require('../../scripts/ci/release-tag');
const { execFileSync } = require('node:child_process');
const path = require('node:path');

test('stuayu の正式版とプレリリースを受け入れる', () => {
    assert.deepEqual(checkReleaseTag('2.17.0-stuayu-261013'), { valid: true, prerelease: false });
    assert.deepEqual(checkReleaseTag('2.17.0-stuayu-261013-rc.1'), { valid: true, prerelease: true });
    assert.deepEqual(checkReleaseTag('2.6.20-stuayu-230411'), { valid: true, prerelease: false });
});
test('旧 upstream 形式は Release 対象外として明確なエラーにする', () => {
    for (const tag of ['v1.6.8', 'v2.6.9', '2.14.0', '2.14.0-beta']) {
        const result = checkReleaseTag(tag);
        assert.equal(result.valid, false, tag);
        assert.match(result.error, /Upstream-format tag is outside the release targets/, tag);
    }
});
test('stuayu 形式の誤りと不正な入力を拒否する', () => {
    assert.match(checkReleaseTag('2.17.0-stuayu-foo').error, /Invalid stuayu release tag/);
    assert.match(checkReleaseTag('2.17.0-stuayu-rc;echo').error, /Invalid stuayu release tag/);
    assert.match(checkReleaseTag('main').error, /Invalid release tag/);
    assert.match(checkReleaseTag('').error, /required/);
    assert.match(checkReleaseTag(undefined).error, /required/);
});
test('リポジトリの stuayu タグは全て受け入れ、upstream タグは全て拒否する', () => {
    const repo = path.resolve(__dirname, '..', '..');
    const tags = execFileSync('git', ['-C', repo, 'tag'], { encoding: 'utf8' }).split('\n').filter(Boolean);
    assert.ok(tags.length > 0, 'git tags are required for this check');
    for (const tag of tags) {
        const result = checkReleaseTag(tag);
        if (tag.includes('-stuayu')) assert.equal(result.valid, true, tag);
        else assert.equal(result.valid, false, tag);
    }
});
