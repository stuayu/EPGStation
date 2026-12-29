'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const test = require('node:test');
const path = require('node:path');
const BetterSqlite3 = require('better-sqlite3');
const {
    buildHeavyAnalysisReadOnlyConnectionOptions,
    assertHeavyAnalysisBenchmarkAdmission,
    executeHeavyAnalysisBenchmark,
    getHeavyAnalysisBenchmarkBlockReason,
    openHeavyAnalysisReadOnlyDatabase,
    parseHeavyAnalysisBenchmarkArgs,
    runHeavyAnalysisBenchmarkCommand,
} = require('../../dist/HeavyAnalysisBenchmarkTool');
const { isHeavyAnalysisBenchmarkPassed } = require('../../dist/model/recorded/analysis/HeavyAnalysisGate');
const Recorded = require('../../dist/db/entities/Recorded').default;
const Reserve = require('../../dist/db/entities/Reserve').default;

test('CLI は録画 ID と D1/D2 以外の引数を拒否する', () => {
    assert.deepEqual(parseHeavyAnalysisBenchmarkArgs(['17', 'd1']), { recordedId: 17, kind: 'd1' });
    assert.throws(() => parseHeavyAnalysisBenchmarkArgs(['0', 'd1']), /Usage/);
    assert.throws(() => parseHeavyAnalysisBenchmarkArgs(['17', 'd3']), /Usage/);
    assert.throws(() => parseHeavyAnalysisBenchmarkArgs(['17', 'd1', 'extra']), /Usage/);
});

test('試験 CLI は完了した計測値と合否を表示し、不合格なら失敗コードを返す', async () => {
    const output = [];
    let runCalls = 0;
    const exitCode = await runHeavyAnalysisBenchmarkCommand(
        async (recordedId, kind) => {
            runCalls++;
            assert.equal(recordedId, 17);
            assert.equal(kind, 'd1');
            return {
                kind,
                recordedId,
                elapsedMs: 1234,
                programDurationMs: 10000,
                passed: false,
                cpuUtilizationAveragePercent: 34,
                gpuUtilizationAvailable: false,
            };
        },
        ['17', 'd1'],
        line => output.push(line),
    );
    assert.equal(exitCode, 1);
    assert.equal(runCalls, 1);
    assert.match(output.join('\n'), /elapsedMs=1234/);
    assert.match(output.join('\n'), /cpu=34%/);
    assert.match(output.join('\n'), /gpu=unavailable/);
    assert.match(output.join('\n'), /result=FAIL/);
});

test('共通試験実行は既存の署名形式で合格結果を保存し、Operator がそのまま検証できる', async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epg-heavy-benchmark-pass-'));
    const file = path.join(dir, 'result.json');
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const config = {
        ffmpeg: 'ffmpeg-local',
        heavyAnalysis: { d1: { enabled: false, command: 'whisper-local', args: ['-f', '%INPUT%'] } },
    };
    const sampler = {
        start: onSample => {
            onSample({ cpuPercent: 25, gpuPercent: 50 });
            onSample({ cpuPercent: 45, gpuPercent: 70 });
        },
        stop: async () => {},
    };
    const result = await executeHeavyAnalysisBenchmark(
        config,
        'd1',
        17,
        10000,
        async () => {},
        sampler,
        file,
        () => 1800000000000,
    );
    assert.equal(result.passed, true);
    assert.equal(result.cpuUtilizationAveragePercent, 35);
    assert.equal(result.gpuUtilizationMaxPercent, 70);
    assert.equal(isHeavyAnalysisBenchmarkPassed(config, 'd1', file), true);
});

test('共通試験実行は解析失敗も不合格として同じ記録へ保存する', async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epg-heavy-benchmark-fail-'));
    const file = path.join(dir, 'result.json');
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const config = {
        ffmpeg: 'ffmpeg-local',
        heavyAnalysis: { d2: { enabled: false, command: 'tesseract-local', args: ['%INPUT%'] } },
    };
    const sampler = { start: onSample => onSample({ cpuPercent: 19 }), stop: async () => {} };
    const result = await executeHeavyAnalysisBenchmark(
        config,
        'd2',
        18,
        10000,
        async () => {
            throw new Error('synthetic analysis failure');
        },
        sampler,
        file,
        () => 1800000000001,
    );
    assert.equal(result.passed, false);
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).results.d2.passed, false);
});

test('CLI 用の SQLite 接続は DB を読み取り専用で開き、マイグレーションを実行しない', () => {
    const options = buildHeavyAnalysisReadOnlyConnectionOptions({ dbtype: 'sqlite' }, '/srv/epgstation');
    assert.equal(options.type, 'better-sqlite3');
    assert.equal(options.readonly, true);
    assert.equal(options.fileMustExist, true);
    assert.equal(options.migrationsRun, false);
    assert.equal(options.synchronize, false);
});

test('CLI の SQLite 接続は既存 DB を読み取れるがデータを変更できず、表を作成しない', async t => {
    const appRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'epg-heavy-readonly-'));
    const dataDir = path.join(appRoot, 'data');
    fs.mkdirSync(dataDir, { recursive: true });
    const databasePath = path.join(dataDir, 'database.db');
    const setup = new BetterSqlite3(databasePath);
    setup.exec("CREATE TABLE sample (value TEXT NOT NULL); INSERT INTO sample (value) VALUES ('before')");
    setup.close();
    t.after(() => fs.rmSync(appRoot, { recursive: true, force: true }));

    const connection = await openHeavyAnalysisReadOnlyDatabase({ dbtype: 'sqlite' }, appRoot);
    try {
        assert.deepEqual(await connection.query(manager => manager.query('SELECT value FROM sample')), [{ value: 'before' }]);
        await assert.rejects(connection.query(manager => manager.query("UPDATE sample SET value = 'after'")));
        await assert.rejects(connection.query(manager => manager.query('CREATE TABLE unexpected (id INTEGER)')));

        // A live Operator connection can commit while the CLI's read-only connection remains open.
        const operator = new BetterSqlite3(databasePath);
        try {
            operator.prepare('INSERT INTO sample (value) VALUES (?)').run('operator write');
        } finally {
            operator.close();
        }
    } finally {
        await connection.close();
    }

    const verify = new BetterSqlite3(databasePath, { readonly: true, fileMustExist: true });
    assert.deepEqual(verify.prepare('SELECT value FROM sample ORDER BY rowid').all(), [
        { value: 'before' },
        { value: 'operator write' },
    ]);
    assert.equal(verify.prepare("SELECT name FROM sqlite_master WHERE name = 'unexpected'").get(), undefined);
    verify.close();
});

test('CLI は Operator と同じ録画中・予約直前ガードを使う', () => {
    assert.equal(getHeavyAnalysisBenchmarkBlockReason({}, 1, false), 'HeavyAnalysisBenchmarkRecordingIsActive');
    assert.equal(
        getHeavyAnalysisBenchmarkBlockReason({ heavyAnalysis: { maxActiveRecordings: 1 } }, 1, false),
        null,
    );
    assert.equal(getHeavyAnalysisBenchmarkBlockReason({}, 0, true), 'HeavyAnalysisBenchmarkRecordingStartsSoon');
    assert.equal(
        getHeavyAnalysisBenchmarkBlockReason({ heavyAnalysis: { recordingStartGuardMinutes: 0 } }, 0, true),
        null,
    );
});

test('CLI の DB admission query は録画中と予約直前を読み取り専用で止める', async () => {
    const makeQuery = (active, upcoming) => async operation =>
        operation({
            getRepository: entity => {
                if (entity === Recorded) return { countBy: async () => active };
                if (entity === Reserve) {
                    return {
                        createQueryBuilder: () => ({
                            where() {
                                return this;
                            },
                            andWhere() {
                                return this;
                            },
                            getOne: async () => (upcoming ? { id: 1 } : null),
                        }),
                    };
                }
                throw new Error('UnexpectedEntity');
            },
        });
    await assert.rejects(
        assertHeavyAnalysisBenchmarkAdmission({}, makeQuery(1, false)),
        /HeavyAnalysisBenchmarkRecordingIsActive/,
    );
    await assert.rejects(
        assertHeavyAnalysisBenchmarkAdmission({}, makeQuery(0, true)),
        /HeavyAnalysisBenchmarkRecordingStartsSoon/,
    );
    await assertHeavyAnalysisBenchmarkAdmission({}, makeQuery(0, false));
});

test('CLI 用の MySQL 接続でもマイグレーションを実行しない', () => {
    const options = buildHeavyAnalysisReadOnlyConnectionOptions(
        { dbtype: 'mysql', mysql: { host: 'localhost', port: 3306, user: 'epg', password: 'secret', database: 'epg' } },
        '/srv/epgstation',
    );
    assert.equal(options.type, 'mysql');
    assert.equal(options.migrationsRun, false);
    assert.equal(options.synchronize, false);
});
