'use strict';

const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const util = require('../../dist/util/ProgramThumbnailUtil');

describe('syobocalBroadcastDayRange (5 時切りの放送日)', () => {
    it('日本時間 5 時前は前日放送日として扱う', () => {
        const startAt = Date.parse('2026-12-30T04:59:00+09:00');
        assert.deepEqual(util.syobocalBroadcastDayRange(startAt), { from: '20261229_050000', to: '20261230_050000' });
    });

    it('日本時間 5 時ちょうどは当日放送日になる', () => {
        const startAt = Date.parse('2026-12-30T05:00:00+09:00');
        assert.deepEqual(util.syobocalBroadcastDayRange(startAt), { from: '20261230_050000', to: '20261231_050000' });
    });
});

describe('isPrivateAddress', () => {
    it('プライベート・ループバック・リンクローカル・CGNAT を内部として判定する', () => {
        for (const address of ['127.0.0.1', '10.0.0.1', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.1.1', '100.64.0.1', '::1', 'fe80::1', 'fd00::1', '::ffff:192.168.0.1']) {
            assert.equal(util.isPrivateAddress(address), true, address);
        }
    });

    it('172.16/12 と 100.64/10 の外側は外部として判定する', () => {
        for (const address of ['172.15.0.1', '172.32.0.1', '100.63.0.1', '100.128.0.1', '8.8.8.8']) {
            assert.equal(util.isPrivateAddress(address), false, address);
        }
    });
});

describe('extractOgImage / titlesMatch', () => {
    it('相対 og:image を絶対化し、http を https に上げる', () => {
        assert.equal(
            util.extractOgImage('<meta property="og:image" content="/img/ogp.png">', 'http://example.jp/tv/'),
            'https://example.jp/img/ogp.png',
        );
        assert.equal(util.extractOgImage('<p>no meta</p>', 'https://example.jp/'), null);
    });

    it('作品名が番組名に含まれる (またはその逆) なら同一視する', () => {
        assert.equal(util.titlesMatch('アニメ 呪術廻戦 第19話', '呪術廻戦'), true);
        assert.equal(util.titlesMatch('呪術廻戦', 'アニメーション映画『呪術廻戦』'), true);
        assert.equal(util.titlesMatch('ニュース', '呪術廻戦'), false);
        assert.equal(util.titlesMatch('', '呪術廻戦'), false);
    });
});
