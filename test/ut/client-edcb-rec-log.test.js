'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { loadClientTs } = require('../support/clientTsLoader');

const util = loadClientTs(path.resolve(__dirname, '../../client/src/util/EdcbRecLogParser.ts'));

// 実物のサンプル (無ければ該当テストは skip)
const SAMPLE_PATH = '/Users/ayumu/prog/EPGStation-edcb-notes/sample-errinfo.txt';
const sampleExists = fs.existsSync(SAMPLE_PATH);

test('実物の errInfo サンプルを解析するとサンプル 2 件・PID 20 件・BonDriver 名が取れる', { skip: sampleExists ? false : 'サンプルファイルが無い' }, () => {
    const text = fs.readFileSync(SAMPLE_PATH, 'utf8');
    const log = util.parseEdcbRecLog(text);

    assert.equal(log.samples.length, 2);
    // 実物のサンプルは日付区切りがスラッシュ (時刻は文字列のまま保持される)
    assert.equal(log.samples[0].time, '2026/12/12 08:33:17');
    assert.equal(log.samples[0].drop, 56);
    assert.equal(log.samples[0].scramble, 0);
    assert.equal(log.samples[0].signal, 67);
    assert.equal(log.samples[1].time, '2026/12/12 08:33:22');
    assert.equal(log.samples[1].drop, 57);

    assert.equal(log.pids.length, 20);
    assert.equal(log.pids[0].pid, '0x0000');
    assert.equal(log.pids[0].total, 18300);
    assert.equal(log.pids[0].drop, 0);
    assert.equal(log.pids[0].scramble, 0);
    assert.equal(log.pids[0].name, 'PAT');
    // 名前に空白を含む行
    assert.equal(log.pids[12].pid, '0x0101');
    assert.equal(log.pids[12].name, 'PMT(ServiceID 0x7038)');
    assert.equal(log.pids[13].name, 'MPEG2 VIDEO');
    // 日本語の名前
    assert.equal(log.pids[15].name, '字幕');
    // 名前が空の行
    assert.equal(log.pids[9].pid, '0x002F');
    assert.equal(log.pids[9].name, '');

    assert.equal(log.bonDriver, 'BonDriver_NetworkProxy_13_Kanto.dll');
    assert.deepEqual(log.others, []);
});

test('手書きの入力でも CRLF / LF・Signal 無し・空白含む名前・others を扱える', () => {
    const text = [
        '2026-12-12 08:33:17 Drop:3 Scramble:1 Signal: 60.5',
        '2026-12-12 08:33:22 Drop:5 Scramble:1', // Signal 無し
        '',
        'PID: 0x0111  Total:    100  Drop:        2  Scramble:         0  MPEG2 VIDEO',
        '使用BonDriver : TestDriver.dll',
        'エラー: 何かが起きた',
    ].join('\r\n');

    const log = util.parseEdcbRecLog(text);

    assert.equal(log.samples.length, 2);
    assert.equal(log.samples[1].signal, null);
    assert.equal(log.samples[0].signal, 60.5);
    assert.equal(log.pids.length, 1);
    assert.equal(log.pids[0].name, 'MPEG2 VIDEO');
    assert.equal(log.bonDriver, 'TestDriver.dll');
    assert.deepEqual(log.others, ['エラー: 何かが起きた']);
});

test('空文字でも例外を投げず空の結果を返す', () => {
    const log = util.parseEdcbRecLog('');
    assert.deepEqual(log, { samples: [], pids: [], bonDriver: null, others: [] });
});

test('数値でない不正な行は例外を投げず others に入る', () => {
    const log = util.parseEdcbRecLog('2026-12-12 08:33:17 Drop:abc Scramble:0\n通常行\n');
    assert.equal(log.samples.length, 0);
    assert.deepEqual(log.others, ['2026-12-12 08:33:17 Drop:abc Scramble:0', '通常行']);
});

test('deltas は最初のサンプルが累計、以降は増加量、リセットは 0', () => {
    const samples = [
        { time: 'a', drop: 10, scramble: 1, signal: 60 },
        { time: 'b', drop: 12, scramble: 3, signal: null },
        { time: 'c', drop: 5, scramble: 0, signal: 55 }, // カウンタのリセット
    ];
    const deltas = util.buildEdcbRecLogDeltas(samples);
    assert.deepEqual(deltas, [
        { time: 'a', dropDelta: 10, scrambleDelta: 1, signal: 60 },
        { time: 'b', dropDelta: 2, scrambleDelta: 2, signal: null },
        { time: 'c', dropDelta: 0, scrambleDelta: 0, signal: 55 },
    ]);
});

test('空のサンプルでは deltas も空', () => {
    assert.deepEqual(util.buildEdcbRecLogDeltas([]), []);
});

test('pickEdcbRecLogDropPids はドロップの多い順・limit 件・ドロップ 0 を除く', () => {
    const pids = [
        { pid: '0x1', total: 10, drop: 3, scramble: 0, name: 'a' },
        { pid: '0x2', total: 10, drop: 7, scramble: 0, name: 'b' },
        { pid: '0x3', total: 10, drop: 0, scramble: 0, name: 'c' },
        { pid: '0x4', total: 10, drop: 5, scramble: 0, name: 'd' },
        { pid: '0x5', total: 10, drop: 7, scramble: 0, name: 'e' },
    ];
    const picked = util.pickEdcbRecLogDropPids(pids, 2);
    assert.equal(picked.length, 2);
    assert.equal(picked[0].drop, 7);
    assert.equal(picked[1].drop, 7);
    // 入力配列は書き換わらない
    assert.equal(pids[0].pid, '0x1');
    assert.equal(pids.length, 5);

    // limit 0 は空
    assert.deepEqual(util.pickEdcbRecLogDropPids(pids, 0), []);
    // ドロップ 0 しか無ければ空
    assert.deepEqual(util.pickEdcbRecLogDropPids([{ pid: '0x9', total: 1, drop: 0, scramble: 0, name: '' }], 5), []);
});

test('summarize は信号の最小/最大/平均と最終サンプルの値を返す', () => {
    const log = {
        samples: [
            { time: 'a', drop: 1, scramble: 0, signal: 60 },
            { time: 'b', drop: 2, scramble: 1, signal: 70 },
            { time: 'c', drop: 3, scramble: 2, signal: null },
        ],
        pids: [],
        bonDriver: null,
        others: [],
    };
    const summary = util.summarizeEdcbRecLog(log);
    assert.equal(summary.signalMin, 60);
    assert.equal(summary.signalMax, 70);
    assert.equal(summary.signalAvg, 65);
    assert.equal(summary.finalDrop, 3);
    assert.equal(summary.finalScramble, 2);
});

test('summarize の平均は小数 2 桁に丸める', () => {
    const log = {
        samples: [
            { time: 'a', drop: 0, scramble: 0, signal: 0.111 },
            { time: 'b', drop: 0, scramble: 0, signal: 0.222 },
        ],
        pids: [],
        bonDriver: null,
        others: [],
    };
    // (0.111 + 0.222) / 2 = 0.1665 -> 0.17
    assert.equal(util.summarizeEdcbRecLog(log).signalAvg, 0.17);
});

test('信号が一件も無ければ summarize の min/max/avg は null、サンプルが無ければ 0', () => {
    const noSignal = {
        samples: [{ time: 'a', drop: 4, scramble: 1, signal: null }],
        pids: [],
        bonDriver: null,
        others: [],
    };
    const summary = util.summarizeEdcbRecLog(noSignal);
    assert.equal(summary.signalMin, null);
    assert.equal(summary.signalMax, null);
    assert.equal(summary.signalAvg, null);
    assert.equal(summary.finalDrop, 4);

    const empty = util.summarizeEdcbRecLog({ samples: [], pids: [], bonDriver: null, others: [] });
    assert.deepEqual(empty, { signalMin: null, signalMax: null, signalAvg: null, finalDrop: 0, finalScramble: 0 });
});
