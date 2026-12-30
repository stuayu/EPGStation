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

const { describeEdcbRecStatus } = require('../../dist/util/EdcbNotify');

test('録画結果の状態の分類: 実機で見た 11 種類を 正常 / 注意 / 失敗 に分ける', () => {
    const levels = { 1: 'info', 6: 'info', 3: 'warn', 4: 'warn', 5: 'warn', 9: 'warn', 11: 'warn', 13: 'warn', 7: 'error', 12: 'error', 15: 'error' };
    for (const [status, level] of Object.entries(levels)) {
        assert.equal(describeEdcbRecStatus(Number(status), '').level, level, `status ${status}`);
    }
    assert.equal(describeEdcbRecStatus(7, '').label, 'チューナー不足');
    assert.equal(describeEdcbRecStatus(12, '').label, '録画開始に失敗');
    // 「空き容量不足」を含むが失敗ではない (別フォルダへ保存できた) ので注意止まり
    assert.equal(describeEdcbRecStatus(11, '録画終了（空き容量不足で別フォルダへの保存が発生）').level, 'warn');
});

test('録画結果の状態: 未知の状態はコメントの語で判定し、無ければ状態番号', () => {
    assert.equal(describeEdcbRecStatus(99, '録画に失敗しました').level, 'error');
    assert.equal(describeEdcbRecStatus(99, '録画に失敗しました').label, '録画に失敗しました');
    assert.equal(describeEdcbRecStatus(99, '何かあった').level, 'info');
    assert.equal(describeEdcbRecStatus(99, '').label, '状態 99');
});
