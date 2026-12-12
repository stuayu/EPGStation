'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');

const { describeEdcbNotify, resolveEdcbServerStatus } = require('../../dist/util/EdcbNotify');

const notify = (notifyId, param4 = '', param1 = 0, param5 = '', param6 = '') => ({ notifyId, param1, param4, param5, param6 });

test('状態の変化 (100) は param1 で 通常 / 録画中 / EPG 取得中 を文言にする', () => {
    assert.equal(resolveEdcbServerStatus(0), 'normal');
    assert.equal(resolveEdcbServerStatus(1), 'recording');
    assert.equal(resolveEdcbServerStatus(2), 'epgcap');
    assert.equal(resolveEdcbServerStatus(9), 'unknown');
    assert.equal(describeEdcbNotify(notify(100, '', 1)).message, 'EDCB の状態: 録画中');
    assert.equal(describeEdcbNotify(notify(100, '', 0)).minor, false);
});

test('録画の開始・終了は EDCB のログ用メッセージをそのまま出し、info で目立たせない', () => {
    const d = describeEdcbNotify(notify(102, '録画開始 ニュース 10:00'));
    assert.equal(d.kind, '録画の開始');
    assert.equal(d.message, '録画開始 ニュース 10:00');
    assert.equal(d.level, 'info');
    assert.equal(d.minor, false);
});

test('チューナーのオープン失敗などの失敗・異常を含むメッセージは error (種類が何でも)', () => {
    for (const text of ['チューナーのオープンに失敗しました', '録画に失敗', 'Tuner open error', 'BonDriver が見つかりません']) {
        const d = describeEdcbNotify(notify(103, text));
        assert.equal(d.level, 'error', text);
        assert.equal(d.minor, false);
    }
    // メッセージが param5 / param6 にあっても拾う
    assert.equal(describeEdcbNotify(notify(101, '', 0, '', 'オープンに失敗')).level, 'error');
    // 予約更新のような目立たない種類でも、失敗を含むなら隠さない
    const hidden = describeEdcbNotify(notify(2, '失敗'));
    assert.equal(hidden.level, 'error');
    assert.equal(hidden.minor, false);
});

test('追従は warn、予約情報の更新などは minor (既定で隠す)', () => {
    assert.equal(describeEdcbNotify(notify(104, '追従しました')).level, 'warn');
    assert.equal(describeEdcbNotify(notify(105)).level, 'warn');
    for (const id of [1, 2, 3, 4, 5, 51]) {
        const d = describeEdcbNotify(notify(id));
        assert.equal(d.minor, true, String(id));
        assert.equal(d.level, 'info');
    }
});

test('未知の種類は「通知 (id)」で隠さずに出す。メッセージが無ければ種類名', () => {
    const d = describeEdcbNotify(notify(150, '何か起きた'));
    assert.equal(d.kind, '通知 (150)');
    assert.equal(d.message, '何か起きた');
    assert.equal(d.minor, false);
    assert.equal(describeEdcbNotify(notify(107)).message, 'EPG 取得の開始');
});
