'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const test = require('node:test');

const clientRequire = createRequire(path.resolve(__dirname, '../../client/package.json'));
const ts = clientRequire('typescript');
const source = fs.readFileSync(path.resolve(__dirname, '../../client/src/util/WatchProgramRecordUtil.ts'), 'utf8');
const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const loaded = { exports: {} };
new Function('require', 'module', 'exports', outputText)(clientRequire, loaded, loaded.exports);
const { findAiringProgram, findRecordingIdOfProgram } = loaded.exports;

const program = (id, startAt, endAt) => ({ id, channelId: 1, startAt, endAt, name: `番組${id}`, isFree: true });

test('開始時刻が一致する番組を優先する', () => {
    const programs = [program(1, 1000, 2000), program(2, 2000, 3000)];
    assert.equal(findAiringProgram(programs, 2000, 1500).id, 2);
});

test('開始時刻が無い・一致しないときは放送時間内の番組を使う', () => {
    const programs = [program(1, 1000, 2000), program(2, 2000, 3000)];
    assert.equal(findAiringProgram(programs, null, 2500).id, 2);
    assert.equal(findAiringProgram(programs, 9999, 1500).id, 1);
});

test('放送時間の終わりちょうどは次の番組 (終了は含まない)', () => {
    const programs = [program(1, 1000, 2000), program(2, 2000, 3000)];
    assert.equal(findAiringProgram(programs, null, 2000).id, 2);
});

test('該当する番組が無ければ null', () => {
    assert.equal(findAiringProgram([], 1000, 1500), null);
    assert.equal(findAiringProgram([program(1, 1000, 2000)], null, 5000), null);
});

test('録画中で、その番組を録画しているものの録画 ID を返す', () => {
    const records = [
        { id: 10, programId: 5, isRecording: false },
        { id: 11, programId: 6, isRecording: true },
        { id: 12, programId: 5, isRecording: true },
    ];
    assert.equal(findRecordingIdOfProgram(records, 5), 12);
});

test('録画が終わったものや別の番組しか無ければ null', () => {
    const records = [
        { id: 10, programId: 5, isRecording: false },
        { id: 11, programId: 6, isRecording: true },
        { id: 13, isRecording: true },
    ];
    assert.equal(findRecordingIdOfProgram(records, 5), null);
    assert.equal(findRecordingIdOfProgram([], 5), null);
});
