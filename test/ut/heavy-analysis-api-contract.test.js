'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const yaml = require('js-yaml');

const root = path.resolve(__dirname, '../..');
const api = yaml.load(fs.readFileSync(path.join(root, 'api.yml'), 'utf8'));
const benchmarkRoute = require('../../dist/model/service/api/recorded/{recordedId}/heavy-analysis-benchmark');
const statusRoute = require('../../dist/model/service/api/heavy-analysis-benchmarks/{jobId}');

test('試験 API は録画 ID と D1/D2 だけを受け取り管理者向けの状態を返す', () => {
    const start = api.paths['/recorded/{recordedId}/heavy-analysis-benchmark'].post;
    const poll = api.paths['/heavy-analysis-benchmarks/{jobId}'].get;
    assert.ok(start && poll);
    assert.deepEqual(start.requestBody.content['application/json'].schema, {
        $ref: '#/components/schemas/HeavyAnalysisBenchmarkRequest',
    });
    const requestSchema = api.components.schemas.HeavyAnalysisBenchmarkRequest;
    assert.deepEqual(requestSchema.required, ['kind']);
    assert.deepEqual(requestSchema.properties.kind.enum, ['d1', 'd2']);
    assert.equal(Object.hasOwn(requestSchema.properties, 'command'), false);
    assert.equal(Object.hasOwn(requestSchema.properties, 'args'), false);
    assert.equal(
        start.responses['202'].content['application/json'].schema.$ref,
        '#/components/schemas/HeavyAnalysisBenchmarkStatus',
    );
    assert.equal(
        poll.responses['200'].content['application/json'].schema.$ref,
        '#/components/schemas/HeavyAnalysisBenchmarkStatus',
    );
    const statusProperties = api.components.schemas.HeavyAnalysisBenchmarkStatus.properties;
    assert.equal(statusProperties.cpuUtilizationAveragePercent.type, 'number');
    assert.equal(statusProperties.cpuUtilizationMaxPercent.type, 'number');
    assert.equal(statusProperties.gpuUtilizationAvailable.type, 'boolean');
    assert.equal(statusProperties.gpuUtilizationAveragePercent.type, 'number');
    assert.equal(statusProperties.gpuUtilizationMaxPercent.type, 'number');
    assert.equal(benchmarkRoute.post.apiDoc.summary.includes('管理者のみ'), true);
    assert.equal(statusRoute.get.apiDoc.summary.includes('管理者のみ'), true);
});

test('C3 検索結果の由来は字幕・文字起こし・OCR に限定する', () => {
    assert.deepEqual(api.components.schemas.CaptionSearchResult.properties.source.enum, [
        'subtitle',
        'transcription',
        'ocr',
    ]);
});
