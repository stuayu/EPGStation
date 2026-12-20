'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');

const { convertRuleToEdcb, convertEdcbToRule, convertRuleTimesToEdcbDates, convertEdcbDatesToRuleTimes } = require('../../dist/util/EdcbRuleConvert');

const CHANNELS = [
    { id: 3231128728, networkId: 32311, serviceId: 28728, channelType: 'GR' },
    { id: 400211, networkId: 4, serviceId: 211, channelType: 'BS' },
    { id: 600101, networkId: 6, serviceId: 101, channelType: 'CS' },
];
const SERVICES = [
    { onid: 32311, tsid: 32311, sid: 28728 },
    { onid: 4, tsid: 16625, sid: 211 },
];
const key = (onid, tsid, sid) => (BigInt(onid) << 32n) | (BigInt(tsid) << 16n) | BigInt(sid);

const rule = (searchOption = {}, reserveOption = {}) => ({
    isTimeSpecification: false,
    searchOption: { keyword: 'ニュース', ...searchOption },
    reserveOption: { enable: true, allowEndLack: true, avoidDuplicate: false, priority: 3, ...reserveOption },
});

test('ルール → EDCB: キーワード・除外・正規表現・番組名のみ・あいまい・優先度・マージンを変換する', () => {
    const r = convertRuleToEdcb(
        rule({ keyword: 'ニュース', ignoreKeyword: '再|総集編', keyRegExp: true, ignoreKeyRegExp: true, keyCS: true, name: true, description: false, extended: false, isFuzzy: true }, { priority: 4, startMarginSec: 30, endMarginSec: 60 }),
        CHANNELS,
        SERVICES,
    );
    assert.equal(r.ok, true);
    assert.deepEqual(r.unsupported, []);
    assert.equal(r.key.andKey, 'ニュース');
    assert.equal(r.key.notKey, '再|総集編');
    assert.equal(r.key.regExp, true);
    assert.equal(r.key.caseSensitive, true);
    assert.equal(r.key.titleOnly, true);
    assert.equal(r.key.aimai, true);
    assert.equal(r.key.keyDisabled, false);
    assert.equal(r.priority, 4);
    assert.equal(r.startMarginSec, 30);
    assert.equal(r.endMarginSec, 60);
    // 概要・詳細も検索するなら番組名のみではない
    assert.equal(convertRuleToEdcb(rule({ name: true, description: true }), CHANNELS, SERVICES).key.titleOnly, false);
});

test('ルール → EDCB: 無効なルールは検索を無効にした自動予約になる。マージンが片方だけなら既定に従う', () => {
    const r = convertRuleToEdcb(rule({}, { enable: false, startMarginSec: 10 }), CHANNELS, SERVICES);
    assert.equal(r.key.keyDisabled, true);
    assert.equal(r.startMarginSec, null);
    assert.equal(r.endMarginSec, null);
    assert.equal(convertRuleToEdcb(rule({}, { priority: 99 }), CHANNELS, SERVICES).priority, 2); // 範囲外は既定
});

test('ルール → EDCB: 局 ID は EDCB のサービス (onid/tsid/sid) に、放送波の指定は局へ展開、全部/未指定は全局', () => {
    const byId = convertRuleToEdcb(rule({ channelIds: [3231128728, 400211] }), CHANNELS, SERVICES);
    assert.deepEqual(byId.key.serviceKeys, [key(32311, 32311, 28728), key(4, 16625, 211)]);

    const byType = convertRuleToEdcb(rule({ GR: true, BS: false, CS: false, SKY: false, BS4K: false, CS4K: false }), CHANNELS, SERVICES);
    assert.deepEqual(byType.key.serviceKeys, [key(32311, 32311, 28728)]);

    const all = convertRuleToEdcb(rule({ GR: true, BS: true, CS: true, SKY: true, BS4K: true, CS4K: true }), CHANNELS, SERVICES);
    assert.deepEqual(all.key.serviceKeys, []);
    assert.deepEqual(convertRuleToEdcb(rule({}), CHANNELS, SERVICES).key.serviceKeys, []);

    // EDCB に無いサービス・EPGStation に無い局は変換できない
    const missing = convertRuleToEdcb(rule({ channelIds: [600101] }), CHANNELS, SERVICES);
    assert.equal(missing.ok, false);
    assert.match(missing.unsupported[0], /EDCB のサービス一覧に無い/);
    assert.equal(convertRuleToEdcb(rule({ channelIds: [123] }), CHANNELS, SERVICES).ok, false);
});

test('ルール → EDCB: ジャンルは ARIB の上位/下位の値 (下位なしは 0xFF)、除外は not フラグ', () => {
    const r = convertRuleToEdcb(rule({ genres: [{ genre: 6, subGenre: 2 }, { genre: 7 }], isGenreExclusion: true }), CHANNELS, SERVICES);
    assert.deepEqual(r.key.contents, [{ contentNibble: 0x0602, userNibble: 0xffff }, { contentNibble: 0x07ff, userNibble: 0xffff }]);
    assert.equal(r.key.notContent, true);
    assert.equal(convertRuleToEdcb(rule({ isGenreExclusion: true }), CHANNELS, SERVICES).key.notContent, false); // ジャンルが無ければ除外の意味がない
});

test('時間帯: 曜日ごとに窓を作り、日をまたぐ窓は終了が翌日。往復で元の時間帯に戻る', () => {
    const times = [{ start: 18, range: 12, week: 0b0000011 }]; // 日・月の 18:00 から 12 時間
    const { dates, unsupported } = convertRuleTimesToEdcbDates(times);
    assert.deepEqual(unsupported, []);
    assert.deepEqual(dates, [
        { startDayOfWeek: 0, startHour: 18, startMin: 0, endDayOfWeek: 1, endHour: 6, endMin: 0 },
        { startDayOfWeek: 1, startHour: 18, startMin: 0, endDayOfWeek: 2, endHour: 6, endMin: 0 },
    ]);
    assert.deepEqual(convertEdcbDatesToRuleTimes(dates).times, [{ start: 18, range: 12, week: 0b0000011 }]);

    // 土曜の夜から日曜へ (曜日が一周する)
    assert.equal(convertRuleTimesToEdcbDates([{ start: 22, range: 4, week: 0b1000000 }]).dates[0].endDayOfWeek, 0);
    // 分単位
    const minute = convertRuleTimesToEdcbDates([{ start: 7, startMinute: 30, range: 1, rangeMinute: 45, week: 0b0000100 }]);
    assert.deepEqual(minute.dates, [{ startDayOfWeek: 2, startHour: 7, startMin: 30, endDayOfWeek: 2, endHour: 8, endMin: 15 }]);
    assert.deepEqual(convertEdcbDatesToRuleTimes(minute.dates).times, [{ start: 7, range: 1, week: 0b0000100, startMinute: 30, rangeMinute: 45 }]);
    // 24 時間以上・長さ 0 は変換できない
    assert.equal(convertRuleTimesToEdcbDates([{ start: 0, range: 24, week: 1 }]).unsupported.length, 1);
    assert.equal(convertRuleTimesToEdcbDates([{ start: 0, range: 0, week: 1 }]).unsupported.length, 1);
    assert.equal(convertEdcbDatesToRuleTimes([{ startDayOfWeek: 0, startHour: 0, startMin: 0, endDayOfWeek: 1, endHour: 0, endMin: 0 }]).unsupported.length, 1);
});

test('ルール → EDCB: 番組の長さは秒を分に。分でない値・変換できない条件は理由を返して ok を false にする', () => {
    const r = convertRuleToEdcb(rule({ durationMin: 900, durationMax: 3600 }), CHANNELS, SERVICES);
    assert.equal(r.key.durationMin, 15);
    assert.equal(r.key.durationMax, 60);
    assert.equal(convertRuleToEdcb(rule({ durationMin: 90 }), CHANNELS, SERVICES).ok, false);

    const bad = convertRuleToEdcb(
        { isTimeSpecification: true, searchOption: { keyword: 'x', isFree: true, isChannelExclusion: true, ignoreKeyword: 'a', ignoreKeywordMatch: 'all', searchPeriods: [{}] }, reserveOption: { enable: true, allowEndLack: true, avoidDuplicate: false } },
        CHANNELS,
        SERVICES,
    );
    assert.equal(bad.ok, false);
    assert.equal(bad.key, null);
    assert.ok(bad.unsupported.length >= 5);
    // 何も指定がないルールは変換しない
    assert.equal(convertRuleToEdcb({ isTimeSpecification: false, searchOption: {}, reserveOption: { enable: true, allowEndLack: true, avoidDuplicate: false } }, CHANNELS, SERVICES).ok, false);
});

const edcbKey = (overrides = {}) => ({
    andKey: 'ニュース',
    notKey: '',
    keyDisabled: false,
    caseSensitive: false,
    regExp: false,
    titleOnly: false,
    contents: [],
    dates: [],
    serviceKeys: [],
    aimai: false,
    notContent: false,
    notDate: false,
    freeCa: 0,
    durationMin: 0,
    durationMax: 0,
    chkRecEnd: false,
    chkRecDay: 6,
    ...overrides,
});
const opt = { priority: 3, startMarginSec: null, endMarginSec: null, recEnabled: true };

test('EDCB → ルール: キーワード・除外・正規表現・局・ジャンル・時間帯・優先度・マージンを変換する', () => {
    const r = convertEdcbToRule(
        edcbKey({
            andKey: 'ニュース', notKey: '再', regExp: true, caseSensitive: true, titleOnly: true, aimai: true,
            serviceKeys: [key(32311, 32311, 28728), key(4, 16625, 211)],
            contents: [{ contentNibble: 0x0602, userNibble: 0 }, { contentNibble: 0x07ff, userNibble: 0 }],
            dates: [{ startDayOfWeek: 0, startHour: 18, startMin: 0, endDayOfWeek: 1, endHour: 6, endMin: 0 }],
            durationMin: 15,
        }),
        { priority: 4, startMarginSec: 10, endMarginSec: 20, recEnabled: true },
        CHANNELS,
    );
    assert.equal(r.ok, true);
    const so = r.rule.searchOption;
    assert.equal(so.keyword, 'ニュース');
    assert.equal(so.ignoreKeyword, '再');
    assert.equal(so.ignoreKeywordMatch, 'any');
    assert.equal(so.keyRegExp, true);
    assert.equal(so.keyCS, true);
    assert.equal(so.name, true);
    assert.equal(so.description, false); // 番組名のみ
    assert.equal(so.isFuzzy, true);
    assert.deepEqual(so.channelIds, [3231128728, 400211]);
    assert.deepEqual(so.genres, [{ genre: 6, subGenre: 2 }, { genre: 7 }]);
    assert.deepEqual(so.times, [{ start: 18, range: 12, week: 1 }]);
    assert.equal(so.durationMin, 900);
    assert.deepEqual({ p: r.rule.reserveOption.priority, s: r.rule.reserveOption.startMarginSec, e: r.rule.reserveOption.endMarginSec, enable: r.rule.reserveOption.enable }, { p: 4, s: 10, e: 20, enable: true });
    assert.equal(r.rule.isTimeSpecification, false);
});

test('EDCB → ルール: 無効な自動予約・録画しない設定はルールも無効。番組名のみでなければ概要・詳細も検索', () => {
    assert.equal(convertEdcbToRule(edcbKey({ keyDisabled: true }), opt, CHANNELS).rule.reserveOption.enable, false);
    assert.equal(convertEdcbToRule(edcbKey(), { ...opt, recEnabled: false }, CHANNELS).rule.reserveOption.enable, false);
    const so = convertEdcbToRule(edcbKey({ titleOnly: false, notKey: 'x' }), opt, CHANNELS).rule.searchOption;
    assert.equal(so.description, true);
    assert.equal(so.extended, true);
    assert.equal(so.ignoreDescription, true);
});

test('EDCB → ルール: 変換できない条件 (録画済み除外・無料有料・EPGStation に無い局・24 時間以上の時間帯) は理由を返す', () => {
    const r = convertEdcbToRule(
        edcbKey({ chkRecEnd: true, freeCa: 1, serviceKeys: [key(1, 2, 3)], dates: [{ startDayOfWeek: 0, startHour: 0, startMin: 0, endDayOfWeek: 1, endHour: 0, endMin: 0 }] }),
        opt,
        CHANNELS,
    );
    assert.equal(r.ok, false);
    assert.equal(r.rule, null);
    assert.equal(r.unsupported.length, 4);
    assert.equal(convertEdcbToRule(edcbKey({ andKey: '' }), opt, CHANNELS).ok, false);
});
