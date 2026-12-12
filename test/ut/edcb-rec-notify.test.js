'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');

const { pickNewEdcbRecFailures, buildEdcbRecNotifyPayload, EDCB_REC_NOTIFY_MAX } = require('../../dist/util/EdcbRecNotify');

const NOW = Date.UTC(2026, 11, 12, 3, 0, 0);
const item = (id, level, extra = {}) => ({ id, title: `番組${id}`, startAt: NOW - 3600000, endAt: NOW - 1800000, stationName: '局', statusLabel: 'x', comment: 'c', level, drops: 0, scrambles: 0, ...extra });

test('初回 (基準なし) は何も通知せず、今の最大 ID を基準にする', () => {
    const r = pickNewEdcbRecFailures([item(5, 'error'), item(9, 'warn'), item(3, 'info')], null, NOW);
    assert.deepEqual(r.notable, []);
    assert.equal(r.nextBaseline, 9);
});

test('基準より新しい失敗・注意だけを古い順に選び、正常は選ばない。基準は最大 ID に進む', () => {
    const r = pickNewEdcbRecFailures([item(12, 'error'), item(11, 'info'), item(10, 'warn'), item(8, 'error')], 9, NOW);
    assert.deepEqual(r.notable.map(i => i.id), [10, 12]);
    assert.equal(r.nextBaseline, 12);
    assert.deepEqual(pickNewEdcbRecFailures([item(12, 'error')], 12, NOW).notable, []);
});

test('開始が 24 時間より前の結果は、新しい ID でも通知しない。一度に通知する件数に上限がある', () => {
    const old = item(20, 'error', { startAt: NOW - 25 * 3600000 });
    assert.deepEqual(pickNewEdcbRecFailures([old], 10, NOW).notable, []);
    const many = Array.from({ length: 30 }, (_, i) => item(100 + i, 'error'));
    const r = pickNewEdcbRecFailures(many, 99, NOW);
    assert.equal(r.notable.length, EDCB_REC_NOTIFY_MAX);
    assert.equal(r.nextBaseline, 129); // 上限を超えた分も基準は進む (あとから大量に通知し直さない)
});

test('通知の内容: 番組名が見出し。ドロップがあるときだけドロップ数を載せる', () => {
    const p = buildEdcbRecNotifyPayload(item(1, 'error', { title: 'ニュース', stationName: 'NHK', statusLabel: 'チューナー不足', comment: 'チューナー不足のため失敗しました' }));
    assert.equal(p.name, 'ニュース');
    assert.equal(p.station, 'NHK');
    assert.equal(p.status, 'チューナー不足');
    assert.equal('drops' in p, false);
    const q = buildEdcbRecNotifyPayload(item(2, 'warn', { drops: 12, scrambles: 1 }));
    assert.equal(q.drops, 12);
    assert.equal(q.scrambles, 1);
});
