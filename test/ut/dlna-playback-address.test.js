'use strict';
require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const { isAllowedDlnaAddress } = require('../../dist/model/dlna/playback/DlnaPlaybackProxy');

test('DLNA 接続先はプライベートとリンクローカルだけを許可する', () => {
    const cases = [
        ['10.0.0.1', true],
        ['172.16.0.1', true],
        ['172.31.255.255', true],
        ['172.32.0.1', false],
        ['192.168.1.1', true],
        ['169.254.1.1', true],
        ['169.254.169.254', false],
        ['127.0.0.1', false],
        ['::1', false],
        ['::ffff:127.0.0.1', false],
        ['::ffff:10.0.0.1', true],
        ['8.8.8.8', false],
        ['fc00::1', true],
        ['fe80::1', true],
        ['fd00:ec2::254', false],
        ['010.0.0.1', false],
        ['167772161', false],
        ['invalid', false],
    ];
    for (const [address, expected] of cases) assert.equal(isAllowedDlnaAddress(address), expected, address);
});

test('URL の数値表記は正規化後の IP で判定する', () => {
    for (const host of ['0177.0.0.1', '2130706433', '0x7f000001']) {
        assert.equal(isAllowedDlnaAddress(new URL(`http://${host}/`).hostname), false, host);
    }
    for (const host of ['012.0.0.1', '167772161']) {
        assert.equal(isAllowedDlnaAddress(new URL(`http://${host}/`).hostname), true, host);
    }
});
