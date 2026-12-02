'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const { loadClientTs } = require('../support/clientTsLoader');

const view = loadClientTs(path.resolve(__dirname, '../../client/src/util/DlnaStatusView.ts'));

test('parseDlnaDeviceLocation: http/https の URL だけ通し、前後の空白は除く', () => {
    assert.deepEqual(view.parseDlnaDeviceLocation('  http://192.168.0.20:8080/description.xml \n'), {
        ok: true,
        location: 'http://192.168.0.20:8080/description.xml',
    });
    assert.equal(view.parseDlnaDeviceLocation('https://nas.local/d.xml').ok, true);
    assert.equal(view.parseDlnaDeviceLocation('http://[fe80::1]:1900/d.xml').ok, true);
});

test('parseDlnaDeviceLocation: 空・他のスキーム・認証情報・形式不正・長すぎる URL は理由つきで拒否する', () => {
    const cases = [
        ['', '入力してください'],
        ['   ', '入力してください'],
        ['ftp://192.168.0.20/d.xml', 'http://'],
        ['file:///etc/passwd', 'http://'],
        ['javascript:alert(1)', 'http://'],
        ['http://user:pass@192.168.0.20/d.xml', 'ユーザー名'],
        ['http://user@192.168.0.20/d.xml', 'ユーザー名'],
        ['これは URL ではありません', '形式'],
        ['192.168.0.20/d.xml', '形式'],
        ['http://192.168.0.20/' + 'a'.repeat(2100), '長すぎ'],
    ];
    for (const [input, expected] of cases) {
        const result = view.parseDlnaDeviceLocation(input);
        assert.equal(result.ok, false, input.slice(0, 40));
        assert.match(result.message, new RegExp(expected), input.slice(0, 40));
    }
});

test('describeDlnaRegisterResult: 新規と更新を言い分ける', () => {
    const device = { friendlyName: 'レコーダー' };
    assert.match(view.describeDlnaRegisterResult({ device, created: true }), /「レコーダー」を登録しました/);
    assert.match(view.describeDlnaRegisterResult({ device, created: false }), /登録済み.*更新/);
});

test('describeDlnaRegisterFailure: HTTP ステータスごとに原因を説明し、機器 URL を含めない', () => {
    assert.match(view.describeDlnaRegisterFailure(400), /登録できません/);
    assert.match(view.describeDlnaRegisterFailure(409), /無効/);
    assert.match(view.describeDlnaRegisterFailure(502), /取得できません/);
    assert.match(view.describeDlnaRegisterFailure(503), /通信用プロセス/);
    for (const status of [null, 500, 404, 0]) {
        assert.equal(view.describeDlnaRegisterFailure(status), '機器を登録できませんでした');
    }
    for (const status of [400, 409, 502, 503, null]) {
        assert.doesNotMatch(view.describeDlnaRegisterFailure(status), /https?:\/\/|\d+\.\d+\.\d+\.\d+/);
    }
});
