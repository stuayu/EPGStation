'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const { createGuideSkips, parseChannels, parseDetail, parseListings } = require('../../dist/model/gguide/GGuideParser');

const fixture = name => JSON.parse(readFileSync(join(__dirname, '../fixtures/gguide', name), 'utf8'));

test('チャンネル fixture を GCN とサービス情報へ変換する', () => {
    const channels = parseChannels(fixture('channels.json'), 'bsd');
    assert.equal(channels.length, 2);
    assert.deepEqual(channels[0], {
        gcn: '1201',
        networkId: 4,
        serviceId: 101,
        name: 'サンプル放送',
        threeDigits: '101',
        mainGcn: '1201',
        serviceType: '1',
        adult: false,
        shop: false,
        is4k: false,
        c4k: false,
        type: 'bsd',
    });
    assert.equal(channels[1].mainGcn, '1201');
    assert.equal(channels[1].adult, false);
});

test('正当な空チャンネル一覧と空番組一覧を許可する', () => {
    assert.deepEqual(parseChannels({ ChannelList: { channel: [] } }, 'otd'), []);
    assert.deepEqual(parseListings([{ Listing: { '@gcn': 1, program: [] } }]), []);
});

test('番組日時を日本標準時としてミリ秒にし、終了境界とジャンルを変換する', () => {
    const [program, crossingMidnight] = parseListings(fixture('listings.json'));
    assert.equal(program.gcn, '1201');
    assert.equal(program.eid, '987654');
    assert.equal(program.startAt, Date.UTC(2026, 11, 30, 0, 30));
    assert.equal(program.endAt, Date.UTC(2026, 11, 30, 2));
    assert.deepEqual([program.genre1, program.subGenre1, program.genre2, program.subGenre2], [1, 4, 2, 3]);
    assert.equal(crossingMidnight.endAt, Date.UTC(2026, 11, 30, 16, 30));
    assert.equal(program.shortDesc, '番組の短い説明');
});

test('実 API の数値形式の starttime / duration は秒数として読む', () => {
    const result = parseListings([
        {
            Listing: {
                '@gcn': 15461,
                program: [
                    { id: 4211, title: '実測番組', startdate: 20261230, starttime: 5600, duration: 10400, genre: [146, 65] },
                    { id: 4212, title: '深夜番組', startdate: '20261230', starttime: 0, duration: 3600 },
                ],
            },
        },
    ]);
    assert.equal(result.length, 2);
    assert.equal(result[0].startAt, Date.UTC(2026, 11, 29, 16, 33, 20));
    assert.equal(result[0].endAt, result[0].startAt + 10400 * 1000);
    assert.equal(result[1].startAt, Date.UTC(2026, 11, 29, 15, 0, 0));
});

test('markupTalent 詳細の複数行説明と出演者を整形する', () => {
    assert.deepEqual(parseDetail(fixture('detail.json')), {
        longDesc: '番組の詳しい説明です。\n出演者や内容の紹介です。',
        talents: ['出演者A', '出演者B'],
    });
    assert.deepEqual(parseDetail({ Detail: {} }), {});
});

const good = { id: 1, title: '正常', startdate: '20261230', starttime: '120000', duration: '010000' };

test('応答全体の形式違いは例外にする', () => {
    for (const root of [null, 1, 'text']) {
        assert.throws(() => parseChannels(root, 'bsd'), /object/);
        assert.throws(() => parseListings(root), /array/);
        assert.throws(() => parseDetail(root), /object/);
    }
    assert.throws(() => parseChannels({}, 'bsd'), /ChannelList/);
    assert.throws(() => parseChannels({ ChannelList: { channel: {} } }, 'bsd'), /array/);
    assert.throws(() => parseListings({}), /array/);
    assert.throws(() => parseDetail({}), /Detail/);
});

test('形式が違う局と番組だけを読み飛ばして数える', () => {
    const skips = createGuideSkips();
    const station = { gcn: 1, networkId: 4, serviceId: 101, name: '局' };
    const channels = parseChannels(
        { ChannelList: { channel: [{}, null, { ...station, gcn: 'x' }, { ...station, main: 3, serviceType: 'x' }] } },
        'bsd',
        skips,
    );
    assert.deepEqual(
        channels.map(c => [c.gcn, c.serviceType, c.mainGcn]),
        [['1', '1', undefined]],
    );
    assert.equal(skips.channels, 3);

    const listings = parseListings(
        [
            null,
            { Listing: { '@gcn': 2, program: 'x' } },
            { Listing: { '@gcn': 9, program: [good] } },
            {
                Listing: {
                    '@gcn': 1,
                    program: [
                        { ...good, startdate: '20260230' },
                        { ...good, id: 'abc' },
                        {},
                        { ...good, shortDesc: 7, genre: [256, 0x14] },
                    ],
                },
            },
            { Listing: { '@gcn': 3, program: [] } },
        ],
        ['1', '2', '3'],
        skips,
    );
    assert.deepEqual(
        listings.map(p => [p.gcn, p.eid, p.shortDesc, p.genre1, p.subGenre1]),
        [['1', '1', undefined, 1, 4]],
    );
    assert.equal(skips.listings, 6);
    assert.deepEqual(skips.stations, ['2']);

    assert.deepEqual(parseDetail({ Detail: { longDesc: ['a', 7], talents: 'x' } }, skips), { longDesc: 'a' });
    assert.equal(skips.details, 2);
});
