'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const SyobocalSource = require('../../dist/model/metadata/syobocal/SyobocalSource').default;

const MIRROR = 'https://mirror.example.test/db.php';
const ORIGIN = 'https://cal.syoboi.jp/db.php';

const programXml =
    '<ProgLookupResponse><Result><Code>200</Code></Result><ProgItems><ProgItem><PID>9</PID><TID>1</TID>' +
    '<StTime>2026-08-01 23:00:00</StTime></ProgItem></ProgItems></ProgLookupResponse>';
const titleXml =
    '<TitleLookupResponse><Result><Code>200</Code></Result><TitleItems><TitleItem><TID>1</TID>' +
    '<Title>本家</Title></TitleItem></TitleItems></TitleLookupResponse>';

/**
 * routes は「URL に含まれる文字列 → 応答」。応答が Error なら投げる
 */
function make(routes, endpoint = MIRROR) {
    const urls = [];
    const http = {
        get: async url => {
            urls.push(url);
            const hit = Object.entries(routes).find(([part]) => url.includes(part));
            if (typeof hit === 'undefined') return { status: 404, text: '{"error":"not found"}' };
            const value = hit[1];
            if (value instanceof Error) throw value;
            return { status: 200, text: typeof value === 'string' ? value : JSON.stringify(value) };
        },
    };

    return { source: new SyobocalSource(http, { resolve: async () => endpoint }), urls };
}

const ready = { full_sync_done: true };
const program = {
    pid: 2,
    tid: 7,
    ch_id: 19,
    start: '2026-08-01T23:00:00+09:00',
    end: '2026-08-01T23:30:00+09:00',
    count: 3,
    subtitle: '三話',
    comment: '',
    flag: 8,
    revision: 1,
    last_update: '2026-07-30T12:00:00+09:00',
};
const day = { ChID: '19', Range: '20260801_050000-20260802_050000' };

test('a whole broadcast day is read from the mirror JSON', async () => {
    const { source, urls } = make({ 'meta.json': ready, 'channels/19/days/2026-08-01.json': { programs: [program] } });
    const rows = await source.programs(day);
    assert.equal(rows[0].TID, '7');
    assert.equal(rows[0].Count, '3');
    assert.equal(rows[0].StTime, '2026-08-01T23:00:00+09:00');
    assert.equal(rows[0].LastUpdate, '2026-07-30 12:00:00');
    assert.equal(
        urls.some(u => u.includes('db.php')),
        false,
    );
});

test('programmes of one title are filtered by channel and range', async () => {
    const programs = [
        program,
        { ...program, pid: 3, ch_id: 4 },
        { ...program, pid: 4, start: '2026-07-01T23:00:00+09:00', end: '2026-07-01T23:30:00+09:00' },
    ];
    const { source } = make({ 'meta.json': ready, 'titles/7/programs.json': { programs } });
    const rows = await source.programs({ ChID: '19', TID: '7', Range: '20260718_050000-20260802_050000' });
    assert.deepEqual(
        rows.map(x => x.PID),
        ['2'],
    );
});

test('a server error on the mirror falls back to the origin', async () => {
    const { source, urls } = make({
        'meta.json': ready,
        'mirror.example.test/api/v1/channels': new Error('ProviderHttpStatus:502'),
        'cal.syoboi.jp': programXml,
    });
    assert.equal((await source.programs(day))[0].PID, '9');
    assert.ok(urls.at(-1).startsWith(`${ORIGIN}?Command=ProgLookup`));
    // 直後の問い合わせは、落ちているミラーを叩き直さない
    const before = urls.length;
    await source.programs(day);
    assert.equal(urls.length, before + 1);
});

test('an unreachable or half-imported mirror is not used', async () => {
    for (const meta of [new Error('fetch failed'), { full_sync_done: false }]) {
        const { source, urls } = make({ 'meta.json': meta, 'cal.syoboi.jp': titleXml });
        assert.equal((await source.titles({ TID: '1' }))[0].Title, '本家');
        assert.equal(urls.length, 2);
    }
});

test('a plain db.php proxy keeps working without the JSON API', async () => {
    const { source } = make({ 'mirror.example.test/db.php': titleXml });
    assert.equal((await source.titles({ TID: '1' }))[0].Title, '本家');
});

test('the origin endpoint never asks for JSON', async () => {
    const { source, urls } = make({ 'cal.syoboi.jp': titleXml }, ORIGIN);
    await source.titles({ TID: '1' });
    assert.equal(urls.length, 1);
});

test('a large difference is still read chunk by chunk', async () => {
    const title = (tid, last) => ({
        tid,
        title: `作品${tid}`,
        short_title: '',
        yomi: '',
        en: '',
        keywords: 'a',
        category: 10,
        first_year: 2026,
        first_month: 7,
        subtitles: [{ count: 1, subtitle: '一話' }],
        last_update: last,
    });
    const { source, urls } = make({
        'meta.json': ready,
        '/api/v1/titles.json': {
            titles: Array.from({ length: 101 }, (_, i) => ({ tid: i + 1, last_update: '2026-08-02T00:00:00+09:00' })),
        },
        'titles/chunks.json': {
            chunks: [
                { chunk: 0, last_update: '2020-01-01T00:00:00+09:00' },
                { chunk: 1, last_update: '2026-08-02T00:00:00+09:00' },
            ],
        },
        'titles/chunks/1/details.json': {
            titles: [title(500, '2020-01-01T00:00:00+09:00'), title(501, '2026-08-02T00:00:00+09:00')],
        },
    });
    const rows = await source.titles({ TID: '*', LastUpdate: '20260801_000000-' });
    assert.deepEqual(
        rows.map(x => x.TID),
        ['501'],
    );
    assert.equal(rows[0].SubTitles, '*1*一話');
    assert.equal(rows[0].LastUpdate, '2026-08-02 00:00:00');
    assert.equal(
        urls.some(u => u.includes('chunks/0/')),
        false,
    );
});

// 本家の 2026-10 の制限を再現する
function officialApi(titles) {
    const urls = [];
    const xml = (code, items) =>
        `<TitleLookupResponse><Result><Code>${code}</Code></Result><TitleItems>${items}</TitleItems></TitleLookupResponse>`;
    const http = {
        get: async url => {
            urls.push(url);
            const q = new URL(url).searchParams;
            const fields = q.get('Fields')?.split(',') ?? [];
            const all = q.get('TID') === '*';
            const tids = all ? titles.map((_, i) => i + 1) : q.get('TID').split(',').map(Number);
            if (q.has('Title') || (!all && tids.length > 100)) return { text: xml(400, '') };
            if (all && fields.some(x => !['TID', 'Title', 'LastUpdate'].includes(x))) return { text: xml(400, '') };
            const items = tids.map(t => `<TitleItem><TID>${t}</TID><Title>${titles[t - 1]}</Title></TitleItem>`);
            return { text: xml(200, items.join('')) };
        },
    };

    return { source: new SyobocalSource(http, { resolve: async () => ORIGIN }), urls };
}

test('the full dictionary is read as a list and then 100 titles at a time', async () => {
    const { source, urls } = officialApi(Array.from({ length: 250 }, (_, i) => `作品${i + 1}`));
    const rows = await source.titles({ TID: '*', Fields: 'TID,Title,SubTitles,LastUpdate' });
    assert.equal(rows.length, 250);
    assert.equal(urls.length, 4);
});

test('a title search on the origin filters the list because Title is gone', async () => {
    const { source, urls } = officialApi(['葬送のフリーレン', '別の作品', '葬送のフリーレン 第2期']);
    const rows = await source.titles({ Title: 'フリーレン' });
    assert.deepEqual(
        rows.map(x => x.TID),
        ['1', '3'],
    );
    await source.titles({ Title: '別の' });
    // 一覧は持ち回る (一覧 1 回 + 詳細 2 回)
    assert.equal(urls.length, 3);
});

test('title search filters the mirror list without db.php', async () => {
    const titles = [
        { tid: 1, title: '魔法の番組 第二期', short_title: '', yomi: 'まほう', first_year: 2026, last_update: null },
        { tid: 2, title: '別の番組', short_title: 'ﾏﾎｳ魔法', yomi: 'べつ', first_year: 2025, last_update: null },
        { tid: 3, title: '無関係', short_title: '', yomi: '', first_year: 2024, last_update: null },
    ];
    const { source, urls } = make({ 'meta.json': ready, '/api/v1/titles.json': { titles } });
    const rows = await source.titles({ Title: '魔法' });
    assert.deepEqual(
        rows.map(x => x.TID),
        ['2', '1'],
    );
    assert.equal(rows[0].FirstYear, '2025');
    await source.titles({ Title: '番組' });
    assert.equal(urls.filter(u => u.endsWith('/titles.json')).length, 1);
    assert.equal(
        urls.some(u => u.includes('db.php')),
        false,
    );
});

test('a mirror list without short titles still searches through db.php', async () => {
    const { source, urls } = make({
        'meta.json': ready,
        '/api/v1/titles.json': { titles: [{ tid: 1, title: '本家', last_update: null }] },
        'db.php': titleXml,
    });
    assert.equal((await source.titles({ Title: '本家' }))[0].TID, '1');
    assert.equal(
        urls.some(u => u.includes('db.php')),
        true,
    );
});

test('a small difference is read title by title', async () => {
    const titles = [
        { tid: 1, title: '新しい', last_update: '2026-08-01T12:00:00+09:00' },
        { tid: 2, title: '古い', last_update: '2026-01-01T12:00:00+09:00' },
    ];
    const { source, urls } = make({
        'meta.json': ready,
        '/api/v1/titles.json': { titles },
        '/api/v1/titles/1.json': { tid: 1, title: '新しい', subtitles: [], last_update: titles[0].last_update },
    });
    const rows = await source.titles({ TID: '*', LastUpdate: '20260801_000000-' });
    assert.deepEqual(
        rows.map(x => x.TID),
        ['1'],
    );
    assert.equal(
        urls.some(u => u.includes('chunks')),
        false,
    );
});

test('only stations with enough broadcasts are taken from the mirror', async () => {
    const station = (service_id, recent_broadcasts, ch_id = 5) => ({
        network_id: 4,
        service_id,
        ch_id,
        recent_broadcasts,
    });
    const { source } = make({
        'meta.json': ready,
        'stations.json': { stations: [station(1, 10), station(2, 9), station(3, 100, null)] },
    });
    assert.deepEqual(await source.stations(), [{ chId: 5, networkId: 4, serviceId: 1 }]);
    assert.equal(await make({}, ORIGIN).source.stations(), null);
});

test('mirror and origin requests identify the EPGStation version and repository', async () => {
    const agents = [];
    const http = {
        get: async (url, option) => {
            agents.push(option?.headers?.['user-agent']);
            if (url.includes('mirror.example.test')) throw new Error('down');
            return { status: 200, text: titleXml };
        },
    };
    const source = new SyobocalSource(http, { resolve: async () => MIRROR });
    await source.titles({ TID: '1' });
    assert.ok(agents.length >= 2);
    for (const agent of agents) {
        assert.match(agent, /^EPGStation\/\d+\.\d+\.\d+\S* \(\+https:\/\/github\.com\/stuayu\/EPGStation\)$/);
    }
});
