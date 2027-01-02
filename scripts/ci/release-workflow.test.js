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
    assert.match(publish, /needs: \[validate, build-gate, verify, docker-publish, android, ios\]/);
    // アプリの配布物 (Android は debug 鍵署名の Release APK、iOS は未署名 IPA) を資産へ加える
    assert.match(publish, /EPGStation-android\.apk/);
    assert.match(publish, /EPGStation-ios-unsigned\.ipa/);
});
test('Release の action はリポジトリ内の gh CLI に統一する (softprops を使わない)', () => {
    assert.doesNotMatch(text, /softprops/);
});

test('再ビルド時は AI 規約の成功と UI の判定をリリース検証で要求する', () => {
    const { verify } = jobs();
    assert.match(verify, /needs: \[validate, build-gate, test, governance, ui-gate, sidecar\]/);
    assert.match(verify, /needs\.governance\.result == 'success' && needs\.ui-gate\.result == 'success'/);
    // UI テストの結果は ui-gate が判定する (macOS ランナー未割り当てだけを通す)
    assert.match(jobs()['ui-gate'], /needs: \[validate, ui-test\]/);
    assert.match(jobs()['ui-gate'], /scripts\/ci\/ui-gate\.js/);
});

test('再ビルド時は sidecar の成功を要求し、iOS の失敗では公開を止めない', () => {
    const all = jobs();
    assert.match(all.sidecar, /_sidecar\.yml/);
    assert.match(all.verify, /needs\.sidecar\.result == 'success'/);
    assert.match(all.publish, /needs\.android\.result == 'success'/);
    assert.doesNotMatch(all.publish, /needs\.ios\.result == 'success'/);
});

test('再利用 workflow が要求する read 権限は、呼び出し側の job が許可している', () => {
    // 許可が足りないと、Release はどの job も始めずに startup_failure になる (actionlint では検出できない)
    const workflows = path.resolve(__dirname, '..', '..', '.github/workflows');
    const top = /^permissions:\n((?:  .+\n)+)/m;
    const scopes = block => (block?.match(/[a-z-]+: (?:read|write)/g) ?? []).map(entry => entry.split(':')[0]);
    for (const [name, body] of Object.entries(jobs())) {
        const called = /uses: \.\/\.github\/workflows\/([\w.-]+\.yml)/.exec(body);
        if (!called) continue;
        const required = scopes(top.exec(fs.readFileSync(path.join(workflows, called[1]), 'utf8'))?.[1]);
        const own = /^    permissions:\n((?:      .+\n?)+)/m.exec(body)?.[1];
        const granted = scopes(own ?? top.exec(text)?.[1]);
        for (const scope of required) assert.ok(granted.includes(scope), `${name}: ${called[1]} needs ${scope}`);
    }
});
