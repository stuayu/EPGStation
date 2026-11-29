'use strict';
require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const { sourceHash } = require('../../dist/model/dlna/series/ExternalSeriesLinkModel');

test('照合元の変更でハッシュが変わり、同じ入力では変わらない', () => {
    const item = { title: '作品 第1話', startAt: null, channelName: null, durationSec: 60 };
    assert.equal(sourceHash(item), sourceHash({ ...item }));
    assert.notEqual(sourceHash(item), sourceHash({ ...item, title: '別作品' }));
});

const Model = require('../../dist/model/dlna/series/ExternalSeriesLinkModel').default;
const entities = Object.fromEntries(
    ['Channel', 'ExternalItem', 'ExternalSeriesLink', 'Series', 'SeriesBroadcast', 'SeriesEpisode'].map(name => [
        name,
        require(`../../dist/db/entities/${name}`).default,
    ]),
);
function fixture(data) {
    const links = new Map((data.links || []).map(link => [link.externalItemId, { ...link }]));
    const writes = [];
    const calls = [];
    const warnings = [];
    const db = {
        findByExternalItemId: async id => links.get(id) || null,
        saveAuto: async (value, now) => {
            writes.push(['save', value.externalItemId]);
            links.set(value.externalItemId, { ...value, manualLock: false, updatedAt: now });
        },
        deleteAuto: async id => {
            writes.push(['delete', id]);
            links.delete(id);
        },
    };
    const repositories = new Map([
        [entities.Channel, { find: async () => data.channels || [] }],
        [
            entities.ExternalItem,
            {
                find: async options => {
                    calls.push(options.take);
                    const cursor = options.where.id.value;
                    return (data.items || [])
                        .filter(
                            item =>
                                item.deviceId === options.where.deviceId &&
                                item.kind === 'item' &&
                                !item.stale &&
                                item.id > cursor,
                        )
                        .slice(0, options.take);
                },
            },
        ],
        [
            entities.ExternalSeriesLink,
            {
                find: async ({ where }) =>
                    [...links.values()].filter(row => where.externalItemId.value.includes(row.externalItemId)),
            },
        ],
        ...['Series', 'SeriesBroadcast', 'SeriesEpisode'].map(name => [
            entities[name],
            {
                find: async ({ where }) =>
                    (
                        data[name === 'Series' ? 'series' : name === 'SeriesBroadcast' ? 'broadcasts' : 'episodes'] ||
                        []
                    ).filter(row => Object.entries(where).every(([key, value]) => value.value.includes(row[key]))),
            },
        ]),
    ]);
    return {
        model: new Model({ getConnection: async () => ({ getRepository: entity => repositories.get(entity) }) }, db, {
            getLogger: () => ({ system: { warn: message => warnings.push(message) } }),
        }),
        links,
        writes,
        calls,
        warnings,
    };
}
const item = (id, title, fields = {}) => ({
    id,
    deviceId: 1,
    kind: 'item',
    stale: false,
    title,
    startAt: null,
    channelName: null,
    durationSec: 60,
    ...fields,
});

test('放送回を優先し話数は抽出と既存話数の一致を要する', async () => {
    const f = fixture({
        items: [item(1, '別の名前 第2話', { channelName: ' ＴＶ局 ', startAt: 100 })],
        channels: [{ id: 7, name: 'TV局' }],
        broadcasts: [{ channelId: 7, startAt: 100, seriesId: 2 }],
        series: [{ id: 2, normalizedTitle: '作品' }],
        episodes: [{ id: 9, seriesId: 2, seasonNumber: 1, episodeNumber: 2 }],
    });
    await f.model.linkDevice(1);
    assert.deepEqual([f.links.get(1).seriesId, f.links.get(1).episodeId, f.links.get(1).confidence], [2, 9, 0.95]);
});

test('タイトル完全一致は一意のときのみ採用し局不明や開始時刻なしを推測しない', async () => {
    const f = fixture({
        items: [item(1, '作品 第1話'), item(2, '重複'), item(3, '不明', { channelName: '無い局', startAt: 100 })],
        series: [
            { id: 1, normalizedTitle: '作品' },
            { id: 2, normalizedTitle: '重複' },
            { id: 3, normalizedTitle: '重複' },
        ],
    });
    await f.model.linkDevice(1);
    assert.equal(f.links.get(1).confidence, 0.85);
    assert.equal(f.links.get(1).episodeId, null);
    assert.equal(f.links.has(2), false);
    assert.equal(f.links.has(3), false);
});

test('手動固定と stale を保持し、同じハッシュは再書き込みせず不一致は解除する', async () => {
    const unchanged = item(1, '作品');
    const f = fixture({
        items: [unchanged, item(2, '別名'), item(3, '別名'), item(4, '別名', { stale: true })],
        series: [{ id: 1, normalizedTitle: '作品' }],
        links: [
            {
                externalItemId: 1,
                seriesId: 1,
                episodeId: null,
                matchMethod: 'title',
                confidence: 0.85,
                sourceHash: sourceHash(unchanged),
            },
            { externalItemId: 2, manualLock: true },
            { externalItemId: 3 },
            { externalItemId: 4 },
        ],
    });
    await f.model.linkDevice(1);
    assert.deepEqual(f.writes, [['delete', 3]]);
    assert.equal(f.links.has(2), true);
    assert.equal(f.links.has(4), true);
});

test('機器の item を 500 件ずつ処理し再同期で書き込みを行わない', async () => {
    const f = fixture({
        items: Array.from({ length: 501 }, (_, i) => item(i + 1, '作品')),
        series: [{ id: 1, normalizedTitle: '作品' }],
    });
    await f.model.linkDevice(1);
    assert.equal(f.writes.length, 501);
    assert.deepEqual(f.calls, [500, 500, 500]);
    f.writes.length = 0;
    await f.model.linkDevice(1);
    assert.equal(f.writes.length, 0);
});

test('放送回一致の方法を保存する', async () => {
    const f = fixture({
        items: [item(1, '別名', { channelName: '局', startAt: 100 })],
        channels: [{ id: 7, name: '局' }],
        broadcasts: [{ channelId: 7, startAt: 100, seriesId: 2 }],
        series: [{ id: 2, normalizedTitle: '作品' }],
    });
    await f.model.linkDevice(1);
    assert.equal(f.links.get(1).matchMethod, 'broadcast');
});

test('後から追加された放送回と話数を再照合する', async () => {
    const source = item(1, '作品 第2話', { channelName: '局', startAt: 100 });
    const data = {
        items: [source],
        channels: [{ id: 7, name: '局' }],
        broadcasts: [],
        series: [{ id: 2, normalizedTitle: '作品' }],
        episodes: [],
    };
    const f = fixture(data);
    await f.model.linkDevice(1);
    data.broadcasts.push({ channelId: 7, startAt: 100, seriesId: 2 });
    data.episodes.push({ id: 9, seriesId: 2, seasonNumber: 1, episodeNumber: 2 });
    await f.model.linkDevice(1);
    assert.deepEqual([f.links.get(1).confidence, f.links.get(1).episodeId], [0.95, 9]);
});

test('削除済みシリーズへの自動リンクを再照合する', async () => {
    const source = item(1, '作品');
    const f = fixture({
        items: [source],
        series: [{ id: 2, normalizedTitle: '作品' }],
        links: [{ externalItemId: 1, seriesId: 1, episodeId: 3, confidence: 0.95, sourceHash: sourceHash(source) }],
    });
    await f.model.linkDevice(1);
    assert.equal(f.links.get(1).seriesId, 2);
});

test('不正な手動リンクは警告し変更せず、別シリーズの話数は再照合する', async () => {
    const a = item(1, '作品 第1話');
    const b = item(2, '作品 第1話');
    const f = fixture({
        items: [a, b],
        series: [
            { id: 1, normalizedTitle: '作品' },
            { id: 2, normalizedTitle: '別作品' },
        ],
        episodes: [
            { id: 8, seriesId: 2, seasonNumber: 1, episodeNumber: 1 },
            { id: 9, seriesId: 1, seasonNumber: 1, episodeNumber: 1 },
        ],
        links: [
            { externalItemId: 1, seriesId: 1, episodeId: 8, manualLock: true, sourceHash: sourceHash(a) },
            { externalItemId: 2, seriesId: 1, episodeId: 8, confidence: 0.95, sourceHash: sourceHash(b) },
        ],
    });
    await f.model.linkDevice(1);
    assert.equal(f.links.get(1).episodeId, 8);
    assert.equal(f.warnings.length, 1);
    assert.equal(f.links.get(2).episodeId, 9);
    assert.deepEqual(f.writes, [['save', 2]]);
});
