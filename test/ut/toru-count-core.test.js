const test = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
require('reflect-metadata');
const Parser = require('../../dist/model/torne/ToruCountParser').default;
const Statistics = require('../../dist/model/torne/ToruCountStatistics').default;
const Matcher = require('../../dist/model/torne/ToruCountMatcher').default;
const Cache = require('../../dist/model/torne/ToruCountCache').default;
const Model = require('../../dist/model/torne/ToruCountModel').default;
const TorneClient = require('../../dist/model/torne/TorneClient').default;

function response(records, group = 1) {
    const buffer = Buffer.alloc(16 + records.length * 8);
    buffer[1] = 1;
    buffer.writeBigUInt64BE((BigInt(group) << 60n) | BigInt(records.length), 8);
    records.forEach(([sid, eid, count], index) => {
        const offset = 16 + index * 8;
        buffer.writeUInt32BE((sid * 0x10000 + eid) >>> 0, offset);
        buffer.writeUInt32BE(count, offset + 4);
    });
    return buffer;
}

test('parser reads unsigned big endian values and keeps the maximum duplicate', () => {
    const sid = 10241;
    const parsed = new Parser().parse(
        response([
            [sid, 7, 1],
            [sid, 7, 0xffffffff],
            [sid, 8, 0],
        ]),
    );
    assert.deepEqual(parsed, [
        { group: 1, serviceId: sid, eventId: 7, count: 0xffffffff },
        { group: 1, serviceId: sid, eventId: 8, count: 0 },
    ]);
});

test('parser rejects truncated headers, records and trailing bytes', () => {
    const parser = new Parser();
    assert.throws(() => parser.parse(Buffer.alloc(7)), /shorter than its header/);
    const missingGroup = Buffer.alloc(8);
    missingGroup[1] = 1;
    assert.throws(() => parser.parse(missingGroup), /group headers/);
    const missingRecord = response([[1, 2, 3]]).subarray(0, 20);
    assert.throws(() => parser.parse(missingRecord), /shorter than its records/);
    assert.throws(() => parser.parse(Buffer.concat([response([]), Buffer.from([1])])), /trailing data/);
});

test('large-response parser matches sync parsing across its yield boundaries', async () => {
    const payload = response(Array.from({ length: 20_000 }, (_value, index) => [10241, index + 1, index]));
    const parser = new Parser();
    assert.deepEqual(await parser.parseYielding(payload), parser.parse(payload));
});

test('statistics use population deviation, CS follows BS base, and thresholds are exact', () => {
    const stats = new Statistics();
    const regional = [1, 1, 1, 100].map((count, index) => ({
        regionId: 10,
        group: 2,
        serviceId: 1,
        eventId: index + 1,
        count,
    }));
    regional.push({ regionId: 10, group: 5, serviceId: 2, eventId: 1, count: 9 });
    const result = stats.calculate(regional);
    assert.equal(result[10].highlightBases[2], 100);
    assert.equal(result[10].highlightBases[5], 100);
    assert.equal(stats.calculate([{ ...regional[0], count: 1 }])[10].highlightBases[2], undefined);
    assert.equal(stats.ratio(300, 100), 3);
    assert.equal(stats.ratio(1, null), null);
    assert.equal(stats.level(2.99), 'normal');
    assert.equal(stats.level(3), 'many');
    assert.equal(stats.level(6), 'so-many');
    assert.equal(stats.level(12), 'festival');
    const national = stats.calculateNational([
        { group: 1, count: 100 },
        { group: 1, count: 10 },
        { group: 1, count: 20 },
        { group: 1, count: 30 },
    ]);
    assert.equal(national.highlightBases[1], 100);
});

test('地域別人気度は地域全体の統計で判定し全国の基準値とは分ける', async () => {
    const serviceId = (23 << 10) | 1;
    const model = new Model({
        fetchRegion: async regionId => regionId === 23
            ? response([
                  [serviceId, 7, 99],
                  [12001, 8, 1],
                  [12002, 9, 1],
                  [12003, 10, 1],
                  [12004, 11, 100],
              ])
            : response([]),
    });
    const startAt = Date.parse('2026-01-01T16:00:00Z');
    const program = {
        id: 'regional', networkId: 1, serviceId, eventId: 7,
        startAt, endAt: startAt + 3_600_000, channelType: 'GR',
        name: '地域別テスト', description: '地域統計',
    };
    assert.equal(await model.refresh([], [program], new Date('2026-01-01T12:00:00Z')), true);
    const count = model.snapshot().programCounts.regional;
    assert.equal(count.localCount, 99);
    assert.equal(count.highlightBase, 99);
    assert.equal(count.ratio, 1);
    assert.equal(count.localHighlightBase, 100);
    assert.equal(count.localRatio, 0.99);
    assert.equal(count.localPopularityLevel, 'normal');
});

test('matcher requires a unique supported broadcast identity and drops event zero', () => {
    const matcher = new Matcher();
    const record = { regionId: 10, group: 1, serviceId: 10241, eventId: 7, count: 5 };
    const program = {
        id: 'p1',
        networkId: 1,
        serviceId: 10241,
        eventId: 7,
        startAt: 1000,
        endAt: 2000,
        channelType: 'GR',
    };
    assert.deepEqual(
        matcher.match([record], [program]).map(item => item.programId),
        ['p1'],
    );
    assert.equal(matcher.match([record], [program, { ...program, id: 'p2' }]).length, 0);
    assert.equal(matcher.match([{ ...record, eventId: 0 }], [program]).length, 0);
    assert.equal(matcher.match([record], [{ ...program, channelType: 'BS' }]).length, 0);
    const duplicateProgram = { ...program, id: 'p2', name: '同時放送', description: '説明' };
    const identifiedProgram = { ...program, name: '同時放送', description: '説明' };
    assert.deepEqual(matcher.match([record], [identifiedProgram, duplicateProgram])[0].programIds, ['p1', 'p2']);
});

test('matcher rejects terrestrial programs whose service ID has no valid region', () => {
    const matcher = new Matcher();
    const serviceId = (9 << 10) | 1;
    const record = { regionId: 23, group: 1, serviceId, eventId: 7, count: 5 };
    const program = {
        id: 'invalid-region',
        networkId: 1,
        serviceId,
        eventId: 7,
        startAt: 1000,
        endAt: 2000,
        channelType: 'GR',
    };

    assert.deepEqual(matcher.match([record], [program]), []);
});

test('cache replacement is atomic and corrupted persistence does not replace good data', () => {
    const cache = new Cache();
    const data = {
        updatedAt: 1,
        rangeStart: '2026-01-01T00:00:00.000Z',
        rangeDays: 8,
        regions: [10],
        regionalRecords: [],
        statistics: {},
        programCounts: {},
    };
    cache.replace(data);
    assert.equal(cache.restore('{broken'), false);
    assert.equal(cache.snapshot().updatedAt, 1);
    assert.equal(cache.restore(cache.serialize()), true);
    assert.equal(cache.snapshot().schemaVersion, 2);
    assert.equal(
        cache.restore(
            JSON.stringify({
                schemaVersion: 1,
                updatedAt: 1,
                rangeStart: '2026-01-01',
                rangeDays: 8,
                regions: [],
                regionalRecords: [],
                statistics: {},
                programCounts: {},
            }),
        ),
        false,
    );
});

test('cache restore rejects future timestamps without replacing the current snapshot', () => {
    const cache = new Cache();
    cache.replace({
        updatedAt: 1,
        rangeStart: '2026-01-01T00:00:00.000Z',
        rangeDays: 8,
        regions: [10],
        regionalRecords: [],
        statistics: {},
        programCounts: {},
    });

    const futureSnapshot = {
        schemaVersion: 2,
        updatedAt: Date.now() + 24 * 60 * 60 * 1000,
        rangeStart: '2026-01-01T00:00:00.000Z',
        rangeDays: 8,
        regions: [10],
        regionalRecords: [],
        statistics: {},
        programCounts: {},
    };

    assert.equal(cache.restore(JSON.stringify(futureSnapshot)), false);
    assert.equal(cache.snapshot().updatedAt, 1);
});

test('キャッシュの分割保存は通常の JSON スナップショットと同じ内容になる', async () => {
    const cache = new Cache();
    cache.replace({
        updatedAt: 1,
        rangeStart: '2026-01-01T00:00:00.000Z',
        rangeDays: 8,
        regions: [10, 23],
        regionalRecords: [{ regionId: 23, group: 1, serviceId: 10241, eventId: 7, count: 30 }],
        statistics: { highlightBases: { 1: 30 }, countsByGroup: { 1: 1 } },
        programCounts: {
            p1: {
                count: 30,
                stationCount: 2,
                localCount: 10,
                highlightBase: 30,
                ratio: 1,
                popularityLevel: 'normal',
                regions: [23],
                updatedAt: 1,
            },
        },
    });
    const chunks = [];
    for await (const chunk of cache.serializeChunks()) chunks.push(chunk);
    assert.deepEqual(JSON.parse(chunks.join('')), cache.snapshot());
});

test('Torne requests do not follow redirects with administrator credentials', async () => {
    const originalPost = axios.post;
    let requestConfig;
    axios.post = async (_endpoint, _body, config) => {
        requestConfig = config;
        return { data: Buffer.alloc(8) };
    };
    try {
        const client = new TorneClient({
            credentials: {
                username: 'test-user',
                password: 'test-password',
                mobileIdAuth: 'test-mobile-auth',
                userId: 'test-user-id',
                deviceId: 'test-device-id',
                version: 'test-version',
            },
        });
        await client.fetchRegion(23, new Date('2026-01-01T00:00:00Z'), 8);
        assert.equal(requestConfig.maxRedirects, 0);
    } finally {
        axios.post = originalPost;
    }
});

test('Torne client rejects an empty administrator credential object', () => {
    assert.throws(() => new TorneClient({ credentials: {} }), /Administrator-provided Torne credentials are required/);
});

test('model atomically refreshes every region, preserves zero and retains old data on failure', async () => {
    const sid = 10241;
    const requestedRegions = [];
    let inFlight = 0;
    let maxInFlight = 0;
    let shouldFail = false;
    const client = {
        fetchRegion: async regionId => {
            requestedRegions.push(regionId);
            inFlight++;
            maxInFlight = Math.max(maxInFlight, inFlight);
            try {
                if (shouldFail) throw new Error('network failure');
                return response(
                    regionId === 10
                        ? [
                              [sid, 7, 20],
                              [sid, 8, 0],
                          ]
                        : [],
                );
            } finally {
                inFlight--;
            }
        },
    };
    const model = new Model(client);
    const channels = [{ type: 'GR', serviceId: sid, networkId: 1, isWatchable: true }];
    const programs = [7, 8].map(eventId => ({
        id: `p${eventId}`,
        networkId: 1,
        serviceId: sid,
        eventId,
        startAt: Date.parse('2026-01-01T16:00:00Z'),
        endAt: Date.parse('2026-01-01T17:00:00Z'),
        channelType: 'GR',
    }));
    assert.equal(await model.refresh(channels, programs, new Date('2026-01-01T12:00:00Z')), true);
    assert.deepEqual(
        requestedRegions,
        Array.from({ length: 53 }, (_value, index) => index + 10),
    );
    assert.equal(maxInFlight, 1);
    assert.equal(model.snapshot().regions.length, 53);
    assert.equal(model.snapshot().programCounts.p7.count, 20);
    assert.equal(model.snapshot().programCounts.p7.localCount, 20);
    assert.equal(model.snapshot().programCounts.p7.stationCount, 1);
    assert.equal(model.snapshot().programCounts.p8.count, 0);
    shouldFail = true;
    assert.equal(await model.refresh(channels, programs, new Date('2026-01-01T16:00:00Z')), false);
    assert.equal(model.snapshot().programCounts.p7.count, 20);
    shouldFail = false;
    assert.equal(await model.refreshManually(channels, programs, new Date('2026-01-01T16:01:00Z')), true);
    assert.equal(await model.refreshManually(channels, programs, new Date('2026-01-01T16:05:00Z')), false);
    await model.rematch([]);
    assert.deepEqual(model.snapshot().programCounts, {});
});

test('model fetches every region even when configured only with an NW channel', async () => {
    const sid = (41 << 10) | 1;
    const requestedRegions = [];
    const model = new Model({
        fetchRegion: async regionId => {
            requestedRegions.push(regionId);
            return response([[sid, 7, 20]]);
        },
    });
    const channels = [{ type: 'NW32', serviceId: sid, networkId: 1, isWatchable: true }];
    const programs = [
        {
            id: 'nw-program',
            networkId: 1,
            serviceId: sid,
            eventId: 7,
            startAt: Date.parse('2026-01-01T16:00:00Z'),
            endAt: Date.parse('2026-01-01T17:00:00Z'),
            channelType: 'NW32',
        },
    ];

    assert.equal(await model.refresh(channels, programs, new Date('2026-01-01T12:00:00Z')), true);
    assert.deepEqual(
        requestedRegions,
        Array.from({ length: 53 }, (_value, index) => index + 10),
    );
    assert.equal(model.snapshot().programCounts['nw-program'].count, 20);
});

test('受信チャンネルが空でも地域番号 10〜62 をすべて順に取得する', async () => {
    const requestedRegions = [];
    const model = new Model({
        fetchRegion: async regionId => {
            requestedRegions.push(regionId);
            return response([]);
        },
    });
    assert.equal(await model.refresh([], [], new Date('2026-01-01T12:00:00Z')), true);
    assert.deepEqual(
        requestedRegions,
        Array.from({ length: 53 }, (_value, index) => index + 10),
    );
    assert.deepEqual(model.snapshot().programCounts, {});
});

test('同時ネット地上波は正規化した番組情報で合算し、広域局の同一 service / event は最大値を一度だけ数える', async () => {
    const sidA = (23 << 10) | 1;
    const sidB = (24 << 10) | 2;
    const wideSid = (1 << 10) | 3;
    const model = new Model({
        fetchRegion: async regionId => {
            if (regionId === 23)
                return response([
                    [sidA, 7, 50],
                    [wideSid, 8, 30],
                ]);
            if (regionId === 24)
                return response([
                    [sidB, 7, 80],
                    [wideSid, 8, 44],
                ]);
            return response([]);
        },
    });
    const startAt = Date.parse('2026-01-01T16:00:00Z');
    const endAt = Date.parse('2026-01-01T17:00:00Z');
    const programs = [
        {
            id: 'station-a',
            networkId: 1,
            serviceId: sidA,
            eventId: 7,
            startAt,
            endAt,
            channelType: 'GR',
            name: '［字］ニュース',
            description: '今日　の [二]天気',
        },
        {
            id: 'station-b',
            networkId: 1,
            serviceId: sidB,
            eventId: 7,
            startAt,
            endAt,
            channelType: 'GR',
            name: '[新]ニュース[再]',
            description: '今日の天気',
        },
        {
            id: 'wide',
            networkId: 1,
            serviceId: wideSid,
            eventId: 8,
            startAt,
            endAt,
            channelType: 'GR',
            name: '広域',
            description: '全国',
        },
        {
            id: 'wide-copy',
            networkId: 1,
            serviceId: wideSid,
            eventId: 8,
            startAt,
            endAt,
            channelType: 'GR',
            name: '広域',
            description: '全国',
        },
    ];
    const channels = programs.map(program => ({
        type: program.channelType,
        serviceId: program.serviceId,
        networkId: 1,
        isWatchable: true,
    }));

    assert.equal(await model.refresh(channels, programs, new Date('2026-01-01T12:00:00Z')), true);
    const counts = model.snapshot().programCounts;
    assert.deepEqual(
        [counts['station-a'].count, counts['station-a'].stationCount, counts['station-a'].localCount],
        [130, 2, 50],
    );
    assert.deepEqual(
        [counts['station-b'].count, counts['station-b'].stationCount, counts['station-b'].localCount],
        [130, 2, 80],
    );
    assert.deepEqual(
        [counts.wide.count, counts.wide.stationCount, counts.wide.localCount, counts.wide.regions],
        [44, 1, 44, [23, 24]],
    );
    assert.deepEqual([counts['wide-copy'].count, counts['wide-copy'].stationCount], [44, 1]);
});

test('番組名が同じでも時刻か説明が違う地上波番組は全国合算しない', async () => {
    const serviceIds = [(23 << 10) | 1, (24 << 10) | 2, (25 << 10) | 3];
    const model = new Model({
        fetchRegion: async regionId => {
            const index = regionId - 23;
            return index >= 0 && index < serviceIds.length
                ? response([[serviceIds[index], 7, (index + 1) * 10]])
                : response([]);
        },
    });
    const startAt = Date.parse('2026-01-01T16:00:00Z');
    const programs = serviceIds.map((serviceId, index) => ({
        id: `different-${index}`,
        networkId: 1,
        serviceId,
        eventId: 7,
        startAt: startAt + (index === 2 ? 60_000 : 0),
        endAt: startAt + 3_600_000 + (index === 2 ? 60_000 : 0),
        channelType: 'GR',
        name: '同じ番組名',
        description: index === 1 ? '異なる説明' : '同じ説明',
    }));
    const channels = programs.map(program => ({
        type: 'GR',
        serviceId: program.serviceId,
        networkId: 1,
        isWatchable: true,
    }));

    assert.equal(await model.refresh(channels, programs, new Date('2026-01-01T12:00:00Z')), true);
    assert.deepEqual(
        programs.map(program => model.snapshot().programCounts[program.id].count),
        [10, 20, 30],
    );
    assert.ok(programs.every(program => model.snapshot().programCounts[program.id].stationCount === 1));
});

test('地域が存在しない応答に失敗しても取得できた地域の全国計を保存し v1 キャッシュは復元しない', async () => {
    const sid = (23 << 10) | 1;
    const model = new Model({
        fetchRegion: async regionId => {
            if (regionId === 10 || regionId === 62) throw new Error('region not available');
            return response(regionId === 23 ? [[sid, 7, 15]] : []);
        },
    });
    const program = {
        id: 'cache-program',
        networkId: 1,
        serviceId: sid,
        eventId: 7,
        startAt: Date.parse('2026-01-01T16:00:00Z'),
        endAt: Date.parse('2026-01-01T17:00:00Z'),
        channelType: 'GR',
        name: 'キャッシュ対象',
        description: '説明',
    };
    assert.equal(
        await model.refresh(
            [{ type: 'GR', serviceId: sid, networkId: 1, isWatchable: true }],
            [program],
            new Date('2026-01-01T12:00:00Z'),
        ),
        true,
    );
    assert.equal(model.snapshot().programCounts['cache-program'].count, 15);
    const serialized = model.serializeCache();
    const restored = new Model({ fetchRegion: async () => response([]) });
    assert.equal(restored.restoreCache(serialized), true);
    assert.equal(restored.snapshot().programCounts['cache-program'].localCount, 15);
    const legacyCache = JSON.parse(serialized);
    delete legacyCache.programCounts['cache-program'].localHighlightBase;
    delete legacyCache.programCounts['cache-program'].localRatio;
    delete legacyCache.programCounts['cache-program'].localPopularityLevel;
    const legacyRestored = new Model({ fetchRegion: async () => response([]) });
    assert.equal(legacyRestored.restoreCache(JSON.stringify(legacyCache)), true);
    await legacyRestored.rematch([program]);
    assert.equal(legacyRestored.snapshot().programCounts['cache-program'].localHighlightBase, 15);
    assert.equal(legacyRestored.snapshot().programCounts['cache-program'].localRatio, 1);
    assert.equal(restored.restoreCache(serialized.replace('"schemaVersion":2', '"schemaVersion":1')), false);
    assert.equal(restored.snapshot().programCounts['cache-program'].count, 15);
});
