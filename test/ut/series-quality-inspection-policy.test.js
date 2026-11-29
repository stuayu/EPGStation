'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const Policy = require('../../dist/model/series/SeriesQualityInspectionPolicy');
const { evaluateRecordedQuality } = require('../../dist/util/RecordedQualityUtil');

const VERSION = Policy.QUALITY_INSPECTION_ANALYSIS_VERSION;
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const stat = { size: 1000, mtimeMs: 1_700_000_000_123.9 };
const storedOf = (overrides = {}) => ({
    state: 'inspected',
    fileSize: 1000,
    fileMtimeMs: 1_700_000_000_123,
    analysisVersion: VERSION,
    attemptCount: 0,
    nextAttemptAt: null,
    ...overrides,
});

test('検査済みで、サイズ・更新時刻・版が一致するファイルは再検査しない', () => {
    assert.equal(Policy.decideQualityInspection(storedOf(), stat, VERSION, 0), 'skip-current');
});

test('未検査・サイズ変化・更新時刻変化・版違いは旧い結果を使わず検査する', () => {
    assert.equal(Policy.decideQualityInspection(null, stat, VERSION, 0), 'inspect');
    assert.equal(Policy.decideQualityInspection(storedOf({ fileSize: 999 }), stat, VERSION, 0), 'inspect');
    assert.equal(Policy.decideQualityInspection(storedOf({ fileMtimeMs: 1 }), stat, VERSION, 0), 'inspect');
    assert.equal(
        Policy.decideQualityInspection(storedOf({ analysisVersion: VERSION - 1 }), stat, VERSION, 0),
        'inspect',
    );
});

test('失敗の再試行期限より前は触らず、過ぎたら検査する (running で残った行も検査する)', () => {
    const now = 1_000_000;
    assert.equal(
        Policy.decideQualityInspection(
            storedOf({ state: 'transient-failed', nextAttemptAt: now + 1 }),
            stat,
            VERSION,
            now,
        ),
        'skip-backoff',
    );
    assert.equal(
        Policy.decideQualityInspection(storedOf({ state: 'transient-failed', nextAttemptAt: now }), stat, VERSION, now),
        'inspect',
    );
    assert.equal(Policy.decideQualityInspection(storedOf({ state: 'running' }), stat, VERSION, now), 'inspect');
});

test('一時失敗の待ちは 1 時間から倍増し、上限 24 時間', () => {
    assert.equal(Policy.qualityInspectionRetryDelayMs(1), HOUR);
    assert.equal(Policy.qualityInspectionRetryDelayMs(2), 2 * HOUR);
    assert.equal(Policy.qualityInspectionRetryDelayMs(3), 4 * HOUR);
    assert.equal(Policy.qualityInspectionRetryDelayMs(50), 24 * HOUR);
});

test('設定は既定値つき・範囲内へ正規化する (未指定は有効、件数と日数は上限内)', () => {
    const def = Policy.resolveSeriesQualityInspectionSettings(undefined);
    assert.deepEqual(def, {
        enable: true,
        delayMs: 15 * 60 * 1000,
        intervalMs: 6 * HOUR,
        maxItemsPerRun: 50,
        itemIntervalMs: 1000,
        recheckDays: 30,
    });
    assert.equal(Policy.resolveSeriesQualityInspectionSettings({ enable: false }).enable, false);
    const clamped = Policy.resolveSeriesQualityInspectionSettings({
        maxItemsPerRun: 0,
        intervalMs: 1,
        recheckDays: 365,
        itemIntervalMs: -5,
    });
    assert.equal(clamped.maxItemsPerRun, 1);
    assert.equal(clamped.intervalMs, 60 * 1000);
    assert.equal(clamped.recheckDays, 90);
    assert.equal(clamped.itemIntervalMs, 0);
    assert.equal(Policy.resolveSeriesQualityInspectionSettings({ recheckDays: 'x' }).recheckDays, 30);
});

test('検査行から判定材料を作る: 版違い・サイズ不一致は古い結果として捨て、解析失敗だけは analysisFailed', () => {
    const summary = Policy.serializeQualityInspectionSummary({
        inspection: {
            fileExists: true,
            containerParsed: true,
            hasVideoOrAudio: true,
            durationPlausible: true,
            inspectedRangeClean: null,
        },
        formatName: 'mpegts',
        videoCodec: 'h264',
        audioCodec: 'aac',
        width: 1920,
        height: 1080,
        durationMs: 1000,
        sizeBytes: 1000,
        sizeMatchesDb: true,
    });
    const ok = { state: 'inspected', analysisVersion: VERSION, fileSize: 1000, summaryJson: summary };
    assert.deepEqual(
        Policy.evidenceFromQualityInspectionRow(ok, 1000, VERSION).inspection,
        JSON.parse(summary).inspection,
    );
    // DB の bigint は文字列で来ることがあるので Number へ揃えて比べる
    assert.ok(Policy.evidenceFromQualityInspectionRow({ ...ok, fileSize: '1000' }, 1000, VERSION).inspection);
    assert.equal(Policy.evidenceFromQualityInspectionRow(ok, 999, VERSION).inspection, null);
    assert.equal(Policy.evidenceFromQualityInspectionRow(ok, 1000, VERSION + 1).inspection, null);
    assert.equal(
        Policy.evidenceFromQualityInspectionRow({ ...ok, summaryJson: '{broken' }, 1000, VERSION).inspection,
        null,
    );
    const failed = Policy.evidenceFromQualityInspectionRow(
        { state: 'analysis-failed', analysisVersion: VERSION, fileSize: 1000, summaryJson: null },
        1000,
        VERSION,
    );
    assert.deepEqual(failed, { inspection: null, storageOffline: false, analysisFailed: true });
    // 保存先オフラインは検査行からは立てない (実際のアクセス結果で決める)
    const offline = Policy.evidenceFromQualityInspectionRow(
        { state: 'storage-offline', analysisVersion: VERSION, fileSize: 1000, summaryJson: null },
        1000,
        VERSION,
    );
    assert.deepEqual(offline, { inspection: null, storageOffline: false, analysisFailed: false });
    assert.deepEqual(Policy.evidenceFromQualityInspectionRow(null, 1000, VERSION), {
        inspection: null,
        storageOffline: false,
        analysisFailed: false,
    });
});

test('検査の代表は元 TS を優先し、無ければ先頭', () => {
    assert.equal(
        Policy.pickQualityInspectionFile([
            { id: 1, type: 'encoded' },
            { id: 2, type: 'ts' },
        ]).id,
        2,
    );
    assert.equal(Policy.pickQualityInspectionFile([{ id: 1, type: 'encoded' }]).id, 1);
    assert.equal(Policy.pickQualityInspectionFile([]), undefined);
});

test('検査材料から assumed-normal になるのは録画結果の裏付けがあるときだけ (null 範囲は否定しない扱い)', () => {
    const inspection = {
        fileExists: true,
        containerParsed: true,
        hasVideoOrAudio: true,
        durationPlausible: true,
        inspectedRangeClean: null,
    };
    // 完了かつ欠落 0 秒 + 検査が肯定 → assumed-normal (範囲未検査 null でも肯定を妨げない)
    const completed = evaluateRecordedQuality({
        dropLog: null,
        recordingResult: { status: 'completed', gapSec: 0 },
        source: 'local',
        inspection,
    });
    assert.equal(completed.level, 'assumed-normal');
    // セッション無し (旧録画) + 検査が肯定 → assumed-normal
    assert.equal(
        evaluateRecordedQuality({ dropLog: null, recordingResult: null, source: 'local', inspection }).level,
        'assumed-normal',
    );
    // 検査が無いときは unknown + 不足理由 (inspection-pending)
    const pending = evaluateRecordedQuality({
        dropLog: null,
        recordingResult: null,
        source: 'local',
        inspection: null,
    });
    assert.equal(pending.level, 'unknown');
    assert.ok(pending.reasons.some(reason => reason.code === 'inspection-pending'));
    // 録画結果が欠落ありなら検査が肯定でも incomplete (上書きしない)
    assert.equal(
        evaluateRecordedQuality({
            dropLog: null,
            recordingResult: { status: 'completed', gapSec: 3 },
            source: 'local',
            inspection,
        }).level,
        'incomplete',
    );
    // 録画結果が部分録画なら検査が肯定でも incomplete
    assert.equal(
        evaluateRecordedQuality({
            dropLog: null,
            recordingResult: { status: 'partial', gapSec: 0 },
            source: 'local',
            inspection,
        }).level,
        'incomplete',
    );
    // 保存先オフラインは削除扱いにせず unknown + storage-offline
    const offline = evaluateRecordedQuality({
        dropLog: null,
        recordingResult: null,
        source: 'local',
        inspection,
        storageOffline: true,
    });
    assert.equal(offline.level, 'unknown');
    assert.ok(offline.reasons.some(reason => reason.code === 'storage-offline'));
    // ファイル解析失敗は analysis-failed の理由
    const failed = evaluateRecordedQuality({
        dropLog: null,
        recordingResult: null,
        source: 'local',
        inspection: null,
        analysisFailed: true,
    });
    assert.equal(failed.level, 'unknown');
    assert.ok(failed.reasons.some(reason => reason.code === 'analysis-failed'));
});

test('再確認期限は既定 30 日 (7〜90 日に丸め)', () => {
    assert.equal(Policy.SeriesQualityInspectionSettingsDefault.RECHECK_DAYS, 30);
    assert.equal(Policy.resolveSeriesQualityInspectionSettings({ recheckDays: 1 }).recheckDays, 7);
    assert.ok(Policy.QUALITY_INSPECTION_STORAGE_OFFLINE_RETRY_MS < DAY);
});
