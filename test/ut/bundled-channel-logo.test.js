'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const BundledChannelLogo = require('../../dist/model/api/channel/BundledChannelLogo').default;
const ChannelApiModel = require('../../dist/model/api/channel/ChannelApiModel').default;

const channel = (networkId, serviceId, channelType, halfWidthName = '') => ({
    networkId,
    serviceId,
    channelType,
    halfWidthName,
});

test('同梱ロゴを局の ID・サブチャンネル・局名から対応付ける', () => {
    const find = c => BundledChannelLogo.findFileName(c);
    assert.equal(find(channel(32736, 1024, 'GR')), 'NID32736-SID1024.png');
    // 地上波のサブチャンネル
    assert.equal(find(channel(32736, 1025, 'GR')), 'NID32736-SID1024.png');
    // NHK は地域が違っても共通
    assert.equal(find(channel(31000, 50000, 'GR', 'NHK総合1・どこか')), 'NID32736-SID1024.png');
    assert.equal(find(channel(32000, 60000, 'GR', 'J:COMテレビ')), 'community-jcom-tv.png');
    assert.equal(find(channel(4, 102, 'BS')), 'NID4-SID101.png');
    assert.equal(find(channel(4, 142, 'BS')), 'NID4-SID141.png');
    assert.equal(find(channel(65000, 1, 'NW1', '知らない局')), null);
});

function setup(hasLogoData, fetch, ids = channel(32736, 1024, 'GR')) {
    return new ChannelApiModel(
        { findId: async () => ({ ...ids, hasLogoData }) },
        { getClient: () => ({ getLogoImage: fetch }) },
        {},
        {},
    );
}

test('受信したロゴを優先し、無い局と取得に失敗した局は同梱ロゴを返す', async () => {
    const received = Buffer.from('received');
    assert.equal(await setup(true, async () => received).getLogo(1), received);

    const png = buffer => buffer.subarray(1, 4).toString() === 'PNG';
    assert.ok(png(await setup(false, async () => assert.fail('取得しない')).getLogo(1)));
    assert.ok(
        png(
            await setup(true, async () => {
                throw Object.assign(new Error('not found'), { status: 404 });
            }).getLogo(1),
        ),
    );
    assert.ok(png(await setup(true, async () => assert.fail('取得しない')).getLogo(1, 'bundled')));
});

test('同梱ロゴが無ければ、同梱優先でも受信したロゴを返す', async () => {
    const received = Buffer.from('received');
    const unknown = channel(65000, 1, 'NW1');
    assert.equal(await setup(true, async () => received, unknown).getLogo(1, 'bundled'), received);
    await assert.rejects(setup(false, async () => received, unknown).getLogo(1, 'bundled'), { message: 'notfound' });
});
