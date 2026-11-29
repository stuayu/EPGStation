'use strict';
const fs = require('node:fs');
const { classify } = require('./release-version');

// 旧 upstream 形式 (v1.6.8 / 2.14.0 など) は Release の対象外。stuayu 形式として不正なものと区別して報告する。
const UPSTREAM_LIKE = /^v?\d+\.\d+/;

/**
 * Release の対象タグか判定する。
 *
 * @param {unknown} tag タグ名
 * @return {{ valid: boolean, prerelease: boolean, error?: string }}
 */
function checkReleaseTag(tag) {
    if (typeof tag !== 'string' || tag.length === 0) return { valid: false, prerelease: false, error: 'Release tag is required' };
    const kind = classify(tag);
    if (kind.valid) return { valid: true, prerelease: kind.prerelease };
    if (tag.includes('-stuayu')) return { valid: false, prerelease: false, error: `Invalid stuayu release tag: ${tag}` };
    if (UPSTREAM_LIKE.test(tag)) return { valid: false, prerelease: false, error: `Upstream-format tag is outside the release targets (stuayu tags only): ${tag}` };
    return { valid: false, prerelease: false, error: `Invalid release tag: ${tag}` };
}

if (require.main === module) {
    const tag = process.argv[2];
    const result = checkReleaseTag(tag);
    if (!result.valid) {
        console.error(result.error);
        process.exitCode = 1;
    } else {
        if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `tag=${tag}\nprerelease=${result.prerelease}\n`);
        console.log(JSON.stringify(result));
    }
}
module.exports = { checkReleaseTag };
