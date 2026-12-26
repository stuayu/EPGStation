'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {
    createDownloadShareToken,
    hashDownloadShareToken,
    normalizeDownloadShareIp,
    resolveDownloadShareClientIp,
    verifyDownloadShareToken,
} = require('../../dist/util/DownloadShareSecurityUtil');

test('共有トークンは256 bitで一意に発行され、digestだけで照合できる', () => {
    const first = createDownloadShareToken();
    const second = createDownloadShareToken();
    assert.match(first.value, /^[A-Za-z0-9_-]{43}$/u);
    assert.match(first.hash, /^[a-f0-9]{64}$/u);
    assert.notEqual(first.value, first.hash);
    assert.notEqual(first.value, second.value);
    assert.equal(verifyDownloadShareToken(first.value, first.hash), true);
    assert.equal(verifyDownloadShareToken(second.value, first.hash), false);
    assert.equal(verifyDownloadShareToken('bad', first.hash), false);
    assert.equal(verifyDownloadShareToken(first.value, 'invalid'), false);
    assert.throws(() => hashDownloadShareToken('bad'), /InvalidDownloadShareToken/u);
});

test('IP を正規化し、socket peer を既定にして未信頼ヘッダーを無視する', () => {
    assert.equal(normalizeDownloadShareIp('2001:0DB8:0:0:0:0:0:1'), '2001:db8::1');
    assert.equal(normalizeDownloadShareIp('::ffff:192.0.2.5'), '192.0.2.5');
    assert.equal(normalizeDownloadShareIp('::ffff:c000:205'), '192.0.2.5');
    assert.equal(normalizeDownloadShareIp('2001:db8::192.0.2.5'), '2001:db8::c000:205');
    assert.equal(normalizeDownloadShareIp('192.000.002.005'), null);
    assert.equal(normalizeDownloadShareIp('fe80::1%en0'), null);
    assert.equal(resolveDownloadShareClientIp('::ffff:192.0.2.8', '203.0.113.9', false), '192.0.2.8');
    assert.equal(resolveDownloadShareClientIp('2001:db8::1', ' 203.0.113.9 ', true), '203.0.113.9');
    assert.equal(resolveDownloadShareClientIp('2001:db8::1', '203.0.113.9, 203.0.113.10', true), null);
    assert.equal(resolveDownloadShareClientIp('2001:db8::1', ['203.0.113.9'], true), null);
    assert.equal(resolveDownloadShareClientIp('invalid', undefined, false), null);
});
