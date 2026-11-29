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

test('parser reads unsigned big endian values and keeps first duplicate', () => {
    const sid = 10241;
    const parsed = new Parser().parse(
        response([
            [sid, 7, 0xffffffff],
            [sid, 7, 1],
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
    assert.equal(cache.snapshot().schemaVersion, 1);
    assert.equal(
        cache.restore(
            JSON.stringify({ schemaVersion: 1, updatedAt: 0, rangeDays: -1, regions: [], regionalRecords: [] }),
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
        schemaVersion: 1,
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
    assert.throws(
        () => new TorneClient({ credentials: {} }),
        /Administrator-provided Torne credentials are required/,
    );
});

test('model atomically refreshes every region, preserves zero and retains old data on failure', async () => {
    const sid = 10241;
    let shouldFail = false;
    const client = {
        fetchRegion: async () => {
            if (shouldFail) throw new Error('network failure');
            return response([
                [sid, 7, 20],
                [sid, 8, 0],
            ]);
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
    assert.equal(model.snapshot().regions[0], 10);
    assert.equal(model.snapshot().programCounts.p7.count, 20);
    assert.equal(model.snapshot().programCounts.p8.count, 0);
    shouldFail = true;
    assert.equal(await model.refresh(channels, programs, new Date('2026-01-01T16:00:00Z')), false);
    assert.equal(model.snapshot().programCounts.p7.count, 20);
    shouldFail = false;
    assert.equal(await model.refreshManually(channels, programs, new Date('2026-01-01T16:01:00Z')), true);
    assert.equal(await model.refreshManually(channels, programs, new Date('2026-01-01T16:05:00Z')), false);
    model.rematch([]);
    assert.deepEqual(model.snapshot().programCounts, {});
});

test('model treats NW1 through NW40 as terrestrial channels and fetches their encoded region', async () => {
    const sid = (41 << 10) | 1;
    const requestedRegions = [];
    const model = new Model({
        fetchRegion: async regionId => {
            requestedRegions.push(regionId);
            return response([[sid, 7, 20]]);
        },
    });
    const channels = [{ type: 'NW32', serviceId: sid, networkId: 1, isWatchable: true }];
    const programs = [{
        id: 'nw-program', networkId: 1, serviceId: sid, eventId: 7,
        startAt: Date.parse('2026-01-01T16:00:00Z'), endAt: Date.parse('2026-01-01T17:00:00Z'), channelType: 'NW32',
    }];

    assert.equal(await model.refresh(channels, programs, new Date('2026-01-01T12:00:00Z')), true);
    assert.deepEqual(requestedRegions, [41]);
    assert.equal(model.snapshot().programCounts['nw-program'].count, 20);
});
