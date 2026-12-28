'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { jstWeekdaySql, weekdayNumbersFromMask } = require('../../dist/model/db/JstWeekdayQuery');

test('曜日のビットマスクは日=0 から土=6 の番号にする', () => {
    assert.deepEqual(weekdayNumbersFromMask(0x01), [0]);
    assert.deepEqual(weekdayNumbersFromMask(0x40), [6]);
    assert.deepEqual(weekdayNumbersFromMask(0x02 | 0x20), [1, 5]);
    assert.deepEqual(weekdayNumbersFromMask(127), [0, 1, 2, 3, 4, 5, 6]);
    assert.deepEqual(weekdayNumbersFromMask(0), []);
});

test('SQLite の曜日式は日本時間の strftime を使う', () => {
    assert.equal(
        jstWeekdaySql('better-sqlite3', 'recorded.startAt'),
        "CAST(strftime('%w', datetime(recorded.startAt / 1000, 'unixepoch', '+9 hours')) AS INTEGER)",
    );
});

test('MySQL の曜日式は epoch 算術 (DIV) で日本時間を求め、セッションのタイムゾーンに依存しない', () => {
    assert.equal(
        jstWeekdaySql('mysql', 'recorded.startAt'),
        'MOD(((recorded.startAt + 32400000) DIV 86400000) + 4, 7)',
    );
});

test('PostgreSQL の曜日式は同じ epoch 算術で、整数の割り算を使う', () => {
    assert.equal(
        jstWeekdaySql('postgres', 'recorded.startAt'),
        'MOD(((recorded.startAt + 32400000) / 86400000) + 4, 7)',
    );
});

test('未対応の DB 種別は曜日式を作らず失敗する', () => {
    assert.throws(() => jstWeekdaySql('unknown', 'recorded.startAt'), /UnsupportedDatabaseType/);
});
