'use strict';
// release.yml の契約: 書き込み権限を持つ job は dry_run のとき起動しない (if で必ず除外する)。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const text = fs.readFileSync(path.resolve(__dirname, '..', '..', '.github/workflows/release.yml'), 'utf8');
/** job 名ごとの本文を返す (次の 2 空白インデントの job まで)。 */
function jobs() {
    const lines = text.split('\n');
    const result = {};
    let current = null;
    for (const line of lines) {
        const header = /^  ([A-Za-z][\w-]*):$/.exec(line);
        if (header) { current = header[1]; result[current] = []; continue; }
        if (current && /^\S/.test(line)) current = null;
        if (current) result[current].push(line);
    }
    return Object.fromEntries(Object.entries(result).map(([name, body]) => [name, body.join('\n')]));
}

test('書き込み権限を持つ job は dry_run のとき起動しない', () => {
    const all = jobs();
    const writers = Object.entries(all).filter(([, body]) => /^\s+(contents|packages): write$/m.test(body)).map(([name]) => name);
    assert.deepEqual(writers.sort(), ['docker-build', 'docker-publish', 'publish']);
    for (const name of writers) {
        assert.match(all[name], /needs\.validate\.outputs\.dry_run != 'true'/, `${name} must be skipped on dry run`);
    }
});
test('検証 job は書き込み権限を持たない', () => {
    const all = jobs();
    for (const name of ['validate', 'web', 'test', 'governance', 'ui-test', 'build', 'verify']) {
        assert.doesNotMatch(all[name], /: write$/m, name);
    }
});
test('公開 job は contents: write だけで、タグの公開は draft 検証を経由する', () => {
    const publish = jobs().publish;
    assert.match(publish, /contents: write/);
    assert.match(publish, /release-publish\.js publish/);
    assert.match(publish, /needs: \[validate, verify, docker-publish, android, ios\]/);
    // アプリの配布物 (Android は debug 鍵署名の Release APK、iOS は未署名 IPA) を資産へ加える
    assert.match(publish, /EPGStation-android\.apk/);
    assert.match(publish, /EPGStation-ios-unsigned\.ipa/);
});
test('Release の action はリポジトリ内の gh CLI に統一する (softprops を使わない)', () => {
    assert.doesNotMatch(text, /softprops/);
});

test('再ビルド時は AI 規約と UI の成功をリリース検証で要求する', () => {
    const { verify } = jobs();
    assert.match(verify, /needs: \[validate, build, test, governance, ui-test\]/);
    assert.match(verify, /needs\.governance\.result == 'success' && needs\.ui-test\.result == 'success'/);
});
