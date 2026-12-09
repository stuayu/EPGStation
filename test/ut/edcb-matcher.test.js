'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { planReserveImport, matchRecInfosByFileName, getFileNameBasename } = require('../../dist/util/EdcbMatcher');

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

// --- getFileNameBasename 7. \ と / の両方を区切りとして扱う ---
test('ベースネームは \\ と / の両方を区切りとして取り出す', () => {
    assert.equal(getFileNameBasename('D:\\EDCB\\Recorded\\2026\\prog.m2ts'), 'prog.m2ts');
    assert.equal(getFileNameBasename('/mnt/edcb/recorded/prog.m2ts'), 'prog.m2ts');
    assert.equal(getFileNameBasename('C:/mixed\\sep.m2ts'), 'sep.m2ts');
    assert.equal(getFileNameBasename('prog.m2ts'), 'prog.m2ts');
    assert.equal(getFileNameBasename('D:\\EDCB\\Recorded\\'), '');
    assert.equal(getFileNameBasename(''), '');
});

// --- matchRecInfosByFileName 8. 両側でベースネームがちょうど1件なら対応づく ---
test('ベースネームが両側でちょうど1件なら対応づく (時刻や局は使わない)', () => {
    // EDCB 側が Windows パスでも、EPGStation 側が POSIX パスでもベースネームで一致する
    const info = recInfo({ filePath: 'D:\\EDCB\\Recorded\\2026\\prog.m2ts' });
    const recorded = [{ id: 500, fileName: 'prog.m2ts' }];
    const result = matchRecInfosByFileName([info], recorded);
    assert.equal(result.length, 1);
    assert.equal(result[0].recordedId, 500);

    // 時刻が大きく違っても、局が違ってもファイル名が一致すれば対応づく
    const infoOther = recInfo({
        filePath: '/mnt/edcb/other.m2ts',
        startAt: NOW + 86400000,
        networkId: 11111,
        serviceId: 22222,
    });
    const resultOther = matchRecInfosByFileName([infoOther], [{ id: 501, fileName: 'other.m2ts' }]);
    assert.equal(resultOther.length, 1);
    assert.equal(resultOther[0].recordedId, 501);
});

// --- matchRecInfosByFileName 9. EDCB 側で同名複数は全て除外 ---
test('同じベースネームが EDCB 側の info で複数ある場合は全て対象外', () => {
    const infoA = recInfo({ id: 1, filePath: 'D:\\EDCB\\Recorded\\dup.m2ts' });
    const infoB = recInfo({ id: 2, filePath: '/mnt/edcb/other/dup.m2ts' });
    const recorded = [{ id: 600, fileName: 'dup.m2ts' }];
    assert.equal(matchRecInfosByFileName([infoA, infoB], recorded).length, 0);

    // 同名が 1 件だけなら通常どおり対応づく
    assert.equal(matchRecInfosByFileName([infoA], recorded).length, 1);
});

// --- matchRecInfosByFileName 10. EPGStation 側で同名複数は除外 ---
test('同じベースネームが EPGStation 側の動画ファイルで複数ある場合は対象外', () => {
    const info = recInfo({ filePath: 'D:\\EDCB\\Recorded\\dup.m2ts' });

    // 別々の録画に同じベースネームの動画ファイル
    const twoRecorded = [
        { id: 700, fileName: 'dup.m2ts' },
        { id: 701, fileName: 'dup.m2ts' },
    ];
    assert.equal(matchRecInfosByFileName([info], twoRecorded).length, 0);

    // 1 本の録画に同じベースネームの動画ファイルが 2 本あっても複数として除外する
    const sameRecorded = [
        { id: 702, fileName: 'dup.m2ts' },
        { id: 702, fileName: 'dup.m2ts' },
    ];
    assert.equal(matchRecInfosByFileName([info], sameRecorded).length, 0);
});

// --- matchRecInfosByFileName 11. 不一致・候補0件・空ベースネーム・出力順 ---
test('候補0件・ベースネーム不一致・空ベースネームは対応しない (出力順は入力順)', () => {
    const info = recInfo({ filePath: 'D:\\EDCB\\Recorded\\a.m2ts' });

    // 録画0件
    assert.equal(matchRecInfosByFileName([info], []).length, 0);

    // ベースネーム不一致
    assert.equal(matchRecInfosByFileName([info], [{ id: 800, fileName: 'b.m2ts' }]).length, 0);

    // EDCB 側・EPGStation 側の空ベースネームは対象外
    const emptyInfo = recInfo({ filePath: 'D:\\EDCB\\Recorded\\' });
    assert.equal(matchRecInfosByFileName([emptyInfo], [{ id: 801, fileName: '' }]).length, 0);
    assert.equal(matchRecInfosByFileName([info], [{ id: 802, fileName: '' }]).length, 0);

    // 別々の録画に別々のファイルが当たれば両方とも残る (出力順は入力順)
    const infoA = recInfo({ id: 1, filePath: 'D:\\EDCB\\Recorded\\a.m2ts' });
    const infoB = recInfo({ id: 2, filePath: 'D:\\EDCB\\Recorded\\b.m2ts' });
    const recorded = [
        { id: 803, fileName: 'b.m2ts' },
        { id: 804, fileName: 'a.m2ts' },
    ];
    const result = matchRecInfosByFileName([infoA, infoB], recorded);
    assert.equal(result.length, 2);
    assert.deepEqual(
        result.map(x => x.info.id),
        [1, 2],
    );
    assert.deepEqual(
        result.map(x => x.recordedId),
        [804, 803],
    );
});
