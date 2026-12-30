'use strict';
// タイムゾーン非依存の証明: 期待値は Date.UTC で組み立てるため、実装がローカル TZ に
// 依存するとこのテストは落ちる。require の前に TZ を固定する。
process.env.TZ = 'America/New_York';
const assert = require('node:assert/strict');
const test = require('node:test');
const { parseEdcbReserves, parseEdcbRecInfos } = require('../../dist/util/EdcbXml');

// --- 仕様書の入力例をそのままフィクスチャとして使う ---
const RESERVE_FIXTURE =
    '<?xml version="1.0" encoding="UTF-8" ?><entry><total>293</total><index>0</index><count>1</count><items><reserveinfo><ID>48803</ID><title>番組A</title><startDate>2026-12-09</startDate><startTime>22:00:00</startTime><duration>1800</duration><service_name>ＴＯＫＹＯ　ＭＸ１</service_name><ONID>32391</ONID><TSID>32391</TSID><SID>23608</SID><eventID>45890</eventID><comment>EPG自動予約</comment><recsetting><recEnabled>1</recEnabled><recMode>1</recMode><priority>2</priority><useMargineFlag>0</useMargineFlag><startMargine>20</startMargine><endMargine>20</endMargine></recsetting></reserveinfo></items></entry>';

const RECINFO_FIXTURE =
    '<?xml version="1.0" encoding="UTF-8" ?><entry><total>1</total><items><recinfo><ID>44579</ID><recFilePath>F:\\EDCB\\a.ts</recFilePath><title>番組B</title><ONID>32722</ONID><TSID>32722</TSID><SID>2064</SID><eventID>45103</eventID><startDate>2026-12-09</startDate><startTime>03:30:00</startTime><duration>1800</duration><drops>51</drops><scrambles>0</scrambles><recStatus>1</recStatus><comment>録画終了</comment></recinfo></items></entry>';

// 2026-12-09 22:00:00 JST = 2026-12-09 13:00:00 UTC
const RESERVE_START_UTC = Date.UTC(2026, 11, 9, 13, 0, 0);
// 2026-12-09 03:30:00 JST = 2026-12-08 18:30:00 UTC
const RECINFO_START_UTC = Date.UTC(2026, 11, 8, 18, 30, 0);

// --- 派生フィクスチャ生成ヘルパー (フィールドを差し替え/削除して応答を作る) ---
const OMIT = Symbol('omit');

const RESERVE_DEFAULTS = {
    total: '293',
    ID: '48803',
    title: '番組A',
    startDate: '2026-12-09',
    startTime: '22:00:00',
    duration: '1800',
    service_name: 'ＴＯＫＹＯ　ＭＸ１',
    ONID: '32391',
    TSID: '32391',
    SID: '23608',
    eventID: '45890',
    comment: 'EPG自動予約',
    recEnabled: '1',
    recMode: '1',
    priority: '2',
    useMargineFlag: '0',
    startMargine: '20',
    endMargine: '20',
};

const RECINFO_DEFAULTS = {
    total: '1',
    ID: '44579',
    recFilePath: 'F:\\EDCB\\a.ts',
    title: '番組B',
    ONID: '32722',
    TSID: '32722',
    SID: '2064',
    eventID: '45103',
    startDate: '2026-12-09',
    startTime: '03:30:00',
    duration: '1800',
    drops: '51',
    scrambles: '0',
    recStatus: '1',
    comment: '録画終了',
};

function el(tag, value) {
    if (value === OMIT || value === undefined) return '';
    return `<${tag}>${value}</${tag}>`;
}

function reserveInfoXml(f) {
    const rec =
        el('recEnabled', f.recEnabled) +
        el('recMode', f.recMode) +
        el('priority', f.priority) +
        el('useMargineFlag', f.useMargineFlag) +
        el('startMargine', f.startMargine) +
        el('endMargine', f.endMargine);
    const recsetting = f.recsetting === OMIT ? '' : `<recsetting>${rec}</recsetting>`;
    const body =
        el('ID', f.ID) +
        el('title', f.title) +
        el('startDate', f.startDate) +
        el('startTime', f.startTime) +
        el('duration', f.duration) +
        el('service_name', f.service_name) +
        el('ONID', f.ONID) +
        el('TSID', f.TSID) +
        el('SID', f.SID) +
        el('eventID', f.eventID) +
        el('comment', f.comment) +
        recsetting;
    return `<reserveinfo>${body}</reserveinfo>`;
}

function recInfoXml(f) {
    const body =
        el('ID', f.ID) +
        el('recFilePath', f.recFilePath) +
        el('title', f.title) +
        el('ONID', f.ONID) +
        el('TSID', f.TSID) +
        el('SID', f.SID) +
        el('eventID', f.eventID) +
        el('startDate', f.startDate) +
        el('startTime', f.startTime) +
        el('duration', f.duration) +
        el('drops', f.drops) +
        el('scrambles', f.scrambles) +
        el('recStatus', f.recStatus) +
        el('comment', f.comment);
    return `<recinfo>${body}</recinfo>`;
}

function entryDoc(itemsXml, total) {
    const totalXml = total === OMIT || total === undefined ? '' : `<total>${total}</total>`;
    return `<?xml version="1.0" encoding="UTF-8" ?><entry>${totalXml}<items>${itemsXml}</items></entry>`;
}

function reserveXml(overrides = {}) {
    const f = { ...RESERVE_DEFAULTS, ...overrides };
    return entryDoc(reserveInfoXml(f), f.total);
}

function recXml(overrides = {}) {
    const f = { ...RECINFO_DEFAULTS, ...overrides };
    return entryDoc(recInfoXml(f), f.total);
}

// --- 1. 予約例が全フィールド通りパースされる ---
test('予約リスト応答の全フィールドを期待通りパースする', () => {
    const result = parseEdcbReserves(RESERVE_FIXTURE);
    assert.equal(result.total, 293);
    assert.equal(result.items.length, 1);
    const r = result.items[0];
    assert.equal(r.id, 48803);
    assert.equal(r.title, '番組A');
    assert.equal(r.startAt, RESERVE_START_UTC);
    assert.equal(r.endAt, RESERVE_START_UTC + 1800000);
    assert.equal(r.serviceName, 'ＴＯＫＹＯ　ＭＸ１');
    assert.equal(r.networkId, 32391);
    assert.equal(r.transportStreamId, 32391);
    assert.equal(r.serviceId, 23608);
    assert.equal(r.eventId, 45890);
    assert.equal(r.enabled, true);
    assert.equal(r.priority, 2);
    assert.equal(r.recMode, 1);
    // useMargineFlag が 0 なのでタグに値があっても null
    assert.equal(r.startMarginSec, null);
    assert.equal(r.endMarginSec, null);
    assert.equal(r.comment, 'EPG自動予約');
});

// --- 2. 録画情報例が全フィールド通りパースされる ---
test('録画情報応答の全フィールドを期待通りパースする', () => {
    const result = parseEdcbRecInfos(RECINFO_FIXTURE);
    assert.equal(result.total, 1);
    assert.equal(result.items.length, 1);
    const r = result.items[0];
    assert.equal(r.id, 44579);
    assert.equal(r.filePath, 'F:\\EDCB\\a.ts');
    assert.equal(r.title, '番組B');
    assert.equal(r.startAt, RECINFO_START_UTC);
    assert.equal(r.endAt, RECINFO_START_UTC + 1800000);
    assert.equal(r.networkId, 32722);
    assert.equal(r.transportStreamId, 32722);
    assert.equal(r.serviceId, 2064);
    assert.equal(r.eventId, 45103);
    assert.equal(r.drops, 51);
    assert.equal(r.scrambles, 0);
    assert.equal(r.recStatus, 1);
    assert.equal(r.comment, '録画終了');
});

// --- 3. eventId が 65535 → null、タグ自体が無ければ null ---
test('eventId が 65535 または欠落なら null になる (予約・録画情報どちらでも)', () => {
    assert.equal(parseEdcbReserves(reserveXml({ eventID: '65535' })).items[0].eventId, null);
    assert.equal(parseEdcbReserves(reserveXml({ eventID: OMIT })).items[0].eventId, null);
    assert.equal(parseEdcbRecInfos(recXml({ eventID: '65535' })).items[0].eventId, null);
    assert.equal(parseEdcbRecInfos(recXml({ eventID: OMIT })).items[0].eventId, null);
});

// --- 4. useMargineFlag でガード時間のパースが切り替わる ---
test('useMargineFlag が 1 ならガード時間は数値、0 ならタグに値があっても null', () => {
    const on = parseEdcbReserves(reserveXml({ useMargineFlag: '1', startMargine: '30', endMargine: '45' }));
    assert.equal(on.items[0].startMarginSec, 30);
    assert.equal(on.items[0].endMarginSec, 45);
    const off = parseEdcbReserves(reserveXml({ useMargineFlag: '0', startMargine: '20', endMargine: '20' }));
    assert.equal(off.items[0].startMarginSec, null);
    assert.equal(off.items[0].endMarginSec, null);
});

// --- 5. title が数字のみでも文字列のまま ---
test('数字のみの title も文字列のまま保持する', () => {
    const result = parseEdcbReserves(reserveXml({ title: '12345' }));
    assert.equal(result.items[0].title, '12345');
    assert.equal(typeof result.items[0].title, 'string');
});

// --- 6. 0件と複数列 ---
test('0件でも例外を投げず空配列を返す', () => {
    const empty = '<?xml version="1.0" encoding="UTF-8" ?><entry><total>0</total><items></items></entry>';
    assert.deepEqual(parseEdcbReserves(empty), { total: 0, items: [] });
    assert.deepEqual(parseEdcbRecInfos(empty), { total: 0, items: [] });
});

test('複数列の reserveinfo / recinfo が全件配列で返る', () => {
    const multiReserve = entryDoc(
        reserveInfoXml({ ...RESERVE_DEFAULTS, ID: '1', title: 'A' }) +
            reserveInfoXml({ ...RESERVE_DEFAULTS, ID: '2', title: 'B' }),
        '2',
    );
    const reserveResult = parseEdcbReserves(multiReserve);
    assert.equal(reserveResult.total, 2);
    assert.equal(reserveResult.items.length, 2);
    assert.equal(reserveResult.items[0].id, 1);
    assert.equal(reserveResult.items[1].id, 2);

    const multiRec = entryDoc(
        recInfoXml({ ...RECINFO_DEFAULTS, ID: '10' }) + recInfoXml({ ...RECINFO_DEFAULTS, ID: '11' }),
        '2',
    );
    const recResult = parseEdcbRecInfos(multiRec);
    assert.equal(recResult.total, 2);
    assert.equal(recResult.items.length, 2);
    assert.equal(recResult.items[0].id, 10);
    assert.equal(recResult.items[1].id, 11);
});

// --- 7. <entry> がない応答と不正 XML ---
test('entry がない応答 (エラー XML・HTML) は例外を投げる', () => {
    assert.throws(() => parseEdcbReserves('<error>x</error>'), /entry/);
    assert.throws(() => parseEdcbRecInfos('<error>x</error>'), /entry/);
    assert.throws(() => parseEdcbReserves('<html><body>nope</body></html>'), /entry/);
    assert.throws(() => parseEdcbRecInfos('<html><body>nope</body></html>'), /entry/);
});

test('不正 XML は例外を投げる', () => {
    const malformed = '<entry><total>1</total><items><reserveinfo';
    assert.throws(() => parseEdcbReserves(malformed), Error);
    assert.throws(() => parseEdcbRecInfos('<entry><total>1</total><items><recinfo'), Error);
});

// --- 8. 必須数値の不正 ---
test('必須数値が不正なら例外を投げる (予約)', () => {
    assert.throws(() => parseEdcbReserves(reserveXml({ ID: OMIT })), /invalid reserveinfo\.ID/);
    assert.throws(() => parseEdcbReserves(reserveXml({ duration: 'abc' })), /invalid reserveinfo\.duration/);
    assert.throws(() => parseEdcbReserves(reserveXml({ ONID: OMIT })), /invalid reserveinfo\.ONID/);
    assert.throws(() => parseEdcbReserves(reserveXml({ total: OMIT })), /invalid total/);
});

test('必須数値が不正なら例外を投げる (録画情報)', () => {
    assert.throws(() => parseEdcbRecInfos(recXml({ ID: OMIT })), /invalid recinfo\.ID/);
    assert.throws(() => parseEdcbRecInfos(recXml({ drops: 'x' })), /invalid recinfo\.drops/);
    assert.throws(() => parseEdcbRecInfos(recXml({ recStatus: OMIT })), /invalid recinfo\.recStatus/);
    assert.throws(() => parseEdcbRecInfos(recXml({ total: OMIT })), /invalid total/);
});

// --- 9. 不正日付 ---
test('実在しない日付 (2026-02-30) は例外を投げる', () => {
    assert.throws(() => parseEdcbReserves(reserveXml({ startDate: '2026-02-30' })), /startDate/);
    assert.throws(() => parseEdcbRecInfos(recXml({ startDate: '2026-02-30' })), /startDate/);
});

// --- 10. recsetting 欠落・ガード必須項目欠落 ---
test('recsetting 欠落は例外を投げる', () => {
    assert.throws(() => parseEdcbReserves(reserveXml({ recsetting: OMIT })), /recsetting/);
});

test('useMargineFlag=1 で startMargine 欠落は例外を投げる', () => {
    assert.throws(() => parseEdcbReserves(reserveXml({ useMargineFlag: '1', startMargine: OMIT })), /startMargine/);
});
