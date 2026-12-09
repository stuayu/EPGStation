'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { planReserveImport, matchRecInfos } = require('../../dist/util/EdcbMatcher');

// --- 固定フィクスチャ (正数 ID・固定時刻) ---
const NOW = 1785225000000;
const CHANNEL = { id: 1, networkId: 32391, serviceId: 23608 };
const OTHER_CHANNEL = { id: 2, networkId: 99999, serviceId: 88888 };
const CHANNELS = [CHANNEL, OTHER_CHANNEL];

// EdcbReserve の必須フィールドを埋めたオブジェクトヘルパー
function reserve(overrides = {}) {
    return {
        id: 100,
        title: '番組',
        startAt: NOW,
        endAt: NOW + 1800000,
        serviceName: 'CH',
        networkId: CHANNEL.networkId,
        transportStreamId: CHANNEL.networkId,
        serviceId: CHANNEL.serviceId,
        eventId: null,
        enabled: true,
        priority: 2,
        recMode: 1,
        startMarginSec: null,
        endMarginSec: null,
        comment: '',
        ...overrides,
    };
}

// EdcbRecInfo の必須フィールドを埋めたオブジェクトヘルパー
function recInfo(overrides = {}) {
    return {
        id: 200,
        filePath: '/a.ts',
        title: '番組',
        startAt: NOW,
        endAt: NOW + 1800000,
        networkId: CHANNEL.networkId,
        transportStreamId: CHANNEL.networkId,
        serviceId: CHANNEL.serviceId,
        eventId: null,
        drops: 0,
        scrambles: 0,
        recStatus: 1,
        comment: '',
        ...overrides,
    };
}

// --- planReserveImport 1. 局が無い → unknownChannel かつ channelId null ---
test('局を引けない予約は unknownChannel かつ channelId null', () => {
    const r = reserve({ networkId: 11111, serviceId: 22222 });
    const result = planReserveImport([r], CHANNELS, [], NOW);
    assert.equal(result.length, 1);
    assert.equal(result[0].channelId, null);
    assert.equal(result[0].status, 'unknownChannel');
});

// --- planReserveImport 2. endAt === now の境界 ---
test('endAt が now 以下なら ended、超えていれば終了扱いではない', () => {
    const ended = planReserveImport([reserve({ endAt: NOW })], CHANNELS, [], NOW);
    assert.equal(ended[0].status, 'ended');
    assert.equal(ended[0].channelId, CHANNEL.id);

    const notEnded = planReserveImport([reserve({ startAt: NOW, endAt: NOW + 1 })], CHANNELS, [], NOW);
    assert.notEqual(notEnded[0].status, 'ended');
    assert.equal(notEnded[0].status, 'importable');
});

// --- planReserveImport 3. disabled と判定順の競合 ---
test('無効予約は disabled、終了済み・重複との競合は判定順に従う', () => {
    // 無効 → disabled
    const disabled = planReserveImport([reserve({ enabled: false })], CHANNELS, [], NOW);
    assert.equal(disabled[0].status, 'disabled');

    // 終了済みかつ無効なら ended が勝つ
    const endedDisabled = planReserveImport([reserve({ enabled: false, endAt: NOW })], CHANNELS, [], NOW);
    assert.equal(endedDisabled[0].status, 'ended');

    // 無効かつ重複ありなら disabled が勝つ
    const existing = [{ channelId: CHANNEL.id, startAt: NOW, endAt: NOW + 1800000 }];
    const disabledDup = planReserveImport([reserve({ enabled: false })], CHANNELS, existing, NOW);
    assert.equal(disabledDup[0].status, 'disabled');
});

// --- planReserveImport 4. 重複の境界 (短い方の半分) ---
test('重複は短い方の番組長の半分より大きい重なりでのみ成立する', () => {
    const r = reserve({ startAt: NOW, endAt: NOW + 1800000 }); // 30分

    // 重なりがちょうど半分 → duplicate ではない
    const existingHalf = [{ channelId: CHANNEL.id, startAt: NOW + 900000, endAt: NOW + 2700000 }];
    assert.equal(planReserveImport([r], CHANNELS, existingHalf, NOW)[0].status, 'importable');

    // 半分を 1ms でも超えたら duplicate
    const existingHalfPlus = [{ channelId: CHANNEL.id, startAt: NOW + 899999, endAt: NOW + 2700000 }];
    assert.equal(planReserveImport([r], CHANNELS, existingHalfPlus, NOW)[0].status, 'duplicate');
});

// --- planReserveImport 5. 別局の重なりは無視・重なりなし ---
test('別局の既存予約の重なりは無視し、重なりがなければ importable', () => {
    const r = reserve({ startAt: NOW, endAt: NOW + 1800000 });
    const otherExisting = [{ channelId: OTHER_CHANNEL.id, startAt: NOW, endAt: NOW + 1800000 }];
    assert.equal(planReserveImport([r], CHANNELS, otherExisting, NOW)[0].status, 'importable');

    // 重なりなし (既存が予約の終了と同時に始まる) → overlap 0 → importable
    const noOverlap = [{ channelId: CHANNEL.id, startAt: NOW + 1800000, endAt: NOW + 3600000 }];
    assert.equal(planReserveImport([r], CHANNELS, noOverlap, NOW)[0].status, 'importable');
});

// --- planReserveImport 6. 非 unknownChannel の channelId と出力順 ---
test('非 unknownChannel の channelId は引けた局の id、出力は入力順', () => {
    const rImport = reserve({ id: 1, startAt: NOW + 3600000, endAt: NOW + 5400000 });
    const rDup = reserve({ id: 2, startAt: NOW, endAt: NOW + 1800000 });
    const rEnded = reserve({ id: 3, endAt: NOW });
    const rDisabled = reserve({ id: 4, enabled: false, startAt: NOW + 3600000, endAt: NOW + 5400000 });
    const existing = [{ channelId: CHANNEL.id, startAt: NOW, endAt: NOW + 1800000 }];

    const result = planReserveImport([rImport, rDup, rEnded, rDisabled], CHANNELS, existing, NOW);
    assert.deepEqual(
        result.map(x => x.status),
        ['importable', 'duplicate', 'ended', 'disabled'],
    );
    assert.deepEqual(
        result.map(x => x.channelId),
        [CHANNEL.id, CHANNEL.id, CHANNEL.id, CHANNEL.id],
    );
    assert.deepEqual(
        result.map(x => x.reserve.id),
        [1, 2, 3, 4],
    );
});

// --- matchRecInfos 7. 許容誤差の境界 ---
test('同一局で許容誤差以内の録画がちょうど1件なら対応づく (境界含む)', () => {
    const info = recInfo({ startAt: NOW });

    // 差 0 → 対応づく
    const exact = matchRecInfos([info], CHANNELS, [{ id: 500, channelId: CHANNEL.id, startAt: NOW }], 1000);
    assert.equal(exact.length, 1);
    assert.equal(exact[0].recordedId, 500);

    // 差がちょうど toleranceMs → 含む
    const edge = matchRecInfos([info], CHANNELS, [{ id: 501, channelId: CHANNEL.id, startAt: NOW + 1000 }], 1000);
    assert.equal(edge.length, 1);
    assert.equal(edge[0].recordedId, 501);

    // toleranceMs + 1 → 含まれない
    const over = matchRecInfos([info], CHANNELS, [{ id: 502, channelId: CHANNEL.id, startAt: NOW + 1001 }], 1000);
    assert.equal(over.length, 0);
});

// --- matchRecInfos 8. 候補0件・2件・別局・局不明 ---
test('候補が0件・2件・別局・局を引けない info は対応しない', () => {
    const info = recInfo({ startAt: NOW });

    // 録画0件
    assert.equal(matchRecInfos([info], CHANNELS, [], 1000).length, 0);

    // 候補2件
    const two = [
        { id: 601, channelId: CHANNEL.id, startAt: NOW },
        { id: 602, channelId: CHANNEL.id, startAt: NOW + 100 },
    ];
    assert.equal(matchRecInfos([info], CHANNELS, two, 1000).length, 0);

    // 別局の録画は候補にならない
    const otherChannel = [{ id: 603, channelId: OTHER_CHANNEL.id, startAt: NOW }];
    assert.equal(matchRecInfos([info], CHANNELS, otherChannel, 1000).length, 0);

    // 局を引けない info
    const unknownInfo = recInfo({ startAt: NOW, networkId: 11111, serviceId: 22222 });
    const matching = [{ id: 604, channelId: CHANNEL.id, startAt: NOW }];
    assert.equal(matchRecInfos([unknownInfo], CHANNELS, matching, 1000).length, 0);
});

// --- matchRecInfos 9. 1録画への複当除外・別録画・出力順 ---
test('1件の録画に複数 info が当たれば全て除外、別々の録画なら両方残る (出力順は入力順)', () => {
    const infoA = recInfo({ id: 1, startAt: NOW });
    const infoB = recInfo({ id: 2, startAt: NOW + 100 });

    // 両方とも同じ1件に当たる → 両方とも除外
    const singleRecorded = [{ id: 700, channelId: CHANNEL.id, startAt: NOW }];
    assert.equal(matchRecInfos([infoA, infoB], CHANNELS, singleRecorded, 1000).length, 0);

    // 別々の録画に当たる → 両方とも残る
    const twoRecorded = [
        { id: 701, channelId: CHANNEL.id, startAt: NOW },
        { id: 702, channelId: CHANNEL.id, startAt: NOW + 100 },
    ];
    const result = matchRecInfos([infoA, infoB], CHANNELS, twoRecorded, 0);
    assert.equal(result.length, 2);
    assert.deepEqual(
        result.map(x => x.info.id),
        [1, 2],
    );
    assert.deepEqual(
        result.map(x => x.recordedId),
        [701, 702],
    );
});
