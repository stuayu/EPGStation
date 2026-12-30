'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const test = require('node:test');
const execFileAsync = promisify(execFile);
const {
    getHeavyAnalysisSignature,
    isHeavyAnalysisBenchmarkPassed,
    isWithinHeavyAnalysisWindow,
    recordHeavyAnalysisBenchmark,
} = require('../../dist/model/recorded/analysis/HeavyAnalysisGate');

test('同じコマンド設定で番組長の半分以内に完了した試験だけ自動解析を許可する', t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epg-d12-benchmark-'));
    const file = path.join(dir, 'result.json');
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const config = {
        ffmpeg: 'ffmpeg-local',
        heavyAnalysis: { d1: { enabled: true, command: 'whisper-local', args: ['-f', '%INPUT%'] } },
    };
    recordHeavyAnalysisBenchmark(
        config,
        'd1',
        { elapsedMs: 5000, programDurationMs: 10000, passed: true, testedAt: 1800000000000 },
        file,
    );
    assert.equal(isHeavyAnalysisBenchmarkPassed(config, 'd1', file), true);
    assert.match(getHeavyAnalysisSignature(config, 'd1'), /^[a-f0-9]{64}$/);

    const changedCommand = {
        ...config,
        heavyAnalysis: { d1: { enabled: true, command: 'other-whisper', args: ['-f', '%INPUT%'] } },
    };
    assert.equal(isHeavyAnalysisBenchmarkPassed(changedCommand, 'd1', file), false);

    recordHeavyAnalysisBenchmark(
        changedCommand,
        'd1',
        { elapsedMs: 5001, programDurationMs: 10000, passed: false, testedAt: 1800000001000 },
        file,
    );
    assert.equal(isHeavyAnalysisBenchmarkPassed(changedCommand, 'd1', file), false);
});

test('使用率項目を持たない既存の保存結果も読み込める', t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epg-d12-benchmark-legacy-'));
    const file = path.join(dir, 'result.json');
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const config = {
        ffmpeg: 'ffmpeg-local',
        heavyAnalysis: { d1: { enabled: true, command: 'whisper-local', args: ['-f', '%INPUT%'] } },
    };
    fs.writeFileSync(
        file,
        JSON.stringify({
            version: 1,
            results: {
                d1: {
                    signature: getHeavyAnalysisSignature(config, 'd1'),
                    elapsedMs: 5000,
                    programDurationMs: 10000,
                    passed: true,
                    testedAt: 1800000000000,
                },
            },
        }),
    );
    assert.equal(isHeavyAnalysisBenchmarkPassed(config, 'd1', file), true);
});

test('CLI と Operator の同時記録でも D1/D2 の両方を保持する', async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epg-d12-benchmark-concurrent-'));
    const file = path.join(dir, 'result.json');
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const config = {
        ffmpeg: 'ffmpeg-local',
        heavyAnalysis: {
            d1: { enabled: false, command: 'whisper-local', args: ['-f', '%INPUT%'] },
            d2: { enabled: false, command: 'tesseract-local', args: ['%INPUT%'] },
        },
    };
    const gateModule = require.resolve('../../dist/model/recorded/analysis/HeavyAnalysisGate');
    const child = `
        const { recordHeavyAnalysisBenchmark } = require(${JSON.stringify(gateModule)});
        const [configText, kind, file] = process.argv.slice(1);
        const config = JSON.parse(configText);
        for (let i = 0; i < 40; i++) recordHeavyAnalysisBenchmark(config, kind, {
            elapsedMs: 1000 + i, programDurationMs: 10000, passed: true, testedAt: 1800000000000 + i,
        }, file);
    `;
    await Promise.all(
        ['d1', 'd2'].map(kind =>
            execFileAsync(process.execPath, ['-e', child, JSON.stringify(config), kind, file], {
                cwd: process.cwd(),
                timeout: 30000,
            }),
        ),
    );
    assert.equal(isHeavyAnalysisBenchmarkPassed(config, 'd1', file), true);
    assert.equal(isHeavyAnalysisBenchmarkPassed(config, 'd2', file), true);
    assert.equal(fs.existsSync(`${file}.lock`), false);
});

test('実行時間帯は開始を含み終了を含まない。日またぎにも対応する', () => {
    assert.equal(
        isWithinHeavyAnalysisWindow(new Date(2026, 0, 1, 1, 0), { windowStart: '01:00', windowEnd: '06:00' }),
        true,
    );
    assert.equal(
        isWithinHeavyAnalysisWindow(new Date(2026, 0, 1, 5, 59), { windowStart: '01:00', windowEnd: '06:00' }),
        true,
    );
    assert.equal(
        isWithinHeavyAnalysisWindow(new Date(2026, 0, 1, 6, 0), { windowStart: '01:00', windowEnd: '06:00' }),
        false,
    );
    assert.equal(
        isWithinHeavyAnalysisWindow(new Date(2026, 0, 1, 23, 30), { windowStart: '23:00', windowEnd: '02:00' }),
        true,
    );
    assert.equal(
        isWithinHeavyAnalysisWindow(new Date(2026, 0, 1, 1, 59), { windowStart: '23:00', windowEnd: '02:00' }),
        true,
    );
    assert.equal(
        isWithinHeavyAnalysisWindow(new Date(2026, 0, 1, 2, 0), { windowStart: '23:00', windowEnd: '02:00' }),
        false,
    );
    assert.equal(
        isWithinHeavyAnalysisWindow(new Date(2026, 0, 1, 12, 0), { windowStart: '12:00', windowEnd: '12:00' }),
        true,
    );
});
