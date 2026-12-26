'use strict';
// 追加した設定を書いていない環境では、取り込み前と同じ挙動になること。
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const stream = require('node:stream');
const load = file => require(`../../dist/model/${file}`);

test('storageAutoDeleteEnabled 未設定は従来どおり自動削除し、false で止める', async () => {
    const Model = load('operator/storage/StorageManageModel').default;
    for (const [recording, expected] of [[undefined, true], [{}, true], [{ storageAutoDeleteEnabled: false }, false]]) {
        const removed = [];
        let free = 1;
        const model = new Model(
            { getLogger: () => ({ system: { info() {}, warn() {}, error() {} } }) },
            { getConfig: () => ({ recording }) },
            { deleteForStorage: async id => { removed.push(id); free = 200 * 1024 * 1024; } },
            {
                findOld: async () => ({
                    id: 7, isRecording: false, isProtected: false, recordingStatus: 'completed',
                    videoFiles: [{ parentDirectoryName: 'A', size: 188, isExternalFile: false }],
                }),
            },
            { dispatch: async () => {} },
            { getPowerActivity: () => ({ updatedAt: Date.now(), encodeRunningCount: 0, encodeWaitingCount: 0, liveStreamCount: 0, recordedStreamCount: 0 }) },
            { findByStates: async () => [] },
        );
        model.getFreeSize = async () => free;
        await model.check([{ name: 'A', path: '/test-only', limitThreshold: 100, action: 'remove' }]);
        assert.equal(removed.length === 1, expected, JSON.stringify(recording));
    }
});

test('externalCommandTimeoutSec 未設定は期限を張らない', async t => {
    const Model = load('operator/externalCommand/ExternalCommandManageModel').default;
    const model = Object.create(Model.prototype);
    model.config = { recording: {} };
    model.log = { system: { info() {}, warn() {}, error() {} } };
    const original = global.setTimeout;
    const delays = [];
    t.after(() => (global.setTimeout = original));
    global.setTimeout = (fn, ms, ...rest) => {
        delays.push(ms);
        return original(fn, ms, ...rest);
    };
    await model.runCommand('noop', { bin: process.execPath, args: ['-e', ''] }, { env: {} });
    assert.equal(delays.some(ms => ms >= 10000), false);
    model.config = { recording: { externalCommandTimeoutSec: 20 } };
    await model.runCommand('noop', { bin: process.execPath, args: ['-e', ''] }, { env: {} });
    assert.equal(delays.includes(20000), true);
});

test('flush を指定しない録画は、書込みが遅いだけでは失敗にせず書き続ける', async () => {
    const Sink = load('operator/recording/RecordingSink').default;
    const slow = () => new stream.Writable({ write() {} });
    const strict = new Sink(slow(), new stream.PassThrough());
    strict.write(Buffer.alloc(188));
    await assert.rejects(strict.finish(20), /FinishTimeout/);
    const file = slow();
    const lenient = new Sink(file, new stream.PassThrough());
    lenient.write(Buffer.alloc(188));
    await lenient.finish(20, false);
    assert.equal(file.destroyed, false);
});

test('preserveUncovered 未設定は従来どおり局全体を置き換える', () => {
    const Model = load('epgUpdater/EPGUpdateManageModel').default;
    const option = epgPolling =>
        Model.prototype.createProgramKeepOption.call({ configuration: { getConfig: () => ({ epgPolling }) } });
    assert.equal(option(undefined).preserveUncovered, false);
    assert.equal(option({}).preserveUncovered, false);
    assert.equal(option({ preserveUncovered: true }).preserveUncovered, true);
});

test('保留中の待機ジョブはスリープや自動削除を止めない', () => {
    const { encodePowerCounts } = load('service/encode/EncodePowerActivity');
    const info = { runningQueue: [], waitQueue: [{}, {}] };
    assert.deepEqual(encodePowerCounts({ getEncodeInfo: () => info, isQueueHeld: () => true }), {
        encodeRunningCount: 0, encodeWaitingCount: 0,
    });
    assert.deepEqual(encodePowerCounts({ getEncodeInfo: () => info, isQueueHeld: () => false }), {
        encodeRunningCount: 0, encodeWaitingCount: 2,
    });
    // 保留中でも Service は時刻を 0 にしない (0 は電源判定で常に処理中になる)
    const source = fs.readFileSync(require.resolve('../../dist/model/service/ServiceExecutor'), 'utf8');
    assert.match(source, /updatedAt: !queueChecked \? 0 : Date\.now\(\)/);
});

test('録画の上流制御と EPG 取得の制限は、未指定なら掛けない (指定すれば掛かる)', async () => {
    const Configuration = load('Configuration').default;
    const defaults = Configuration.DEFAULT_VALUE;
    const retry = load('operator/recording/RecordingRetryPolicy').resolveRecordingRetryConfig;
    const reconnect = load('operator/recording/RecordingStreamEndPolicy').resolveRecordingReconnectConfig;
    const epg = load('epgUpdater/EPGPollingConfig').resolveEpgPollingConfig;
    const { withEpgReadDeadline } = load('epgUpdater/EPGReadDeadline');

    // recording / epgPolling を書いていない (既定値が入る) 場合と、書いたが該当キーが無い場合
    for (const recording of [defaults.recording, {}]) {
        const r = retry(recording);
        assert.equal(r.connectTimeoutMs, 0);
        assert.equal(r.tunerBusyGraceMs, Infinity);
        assert.equal(reconnect(recording).jitterPercent, 0);
    }
    for (const epgPolling of [defaults.epgPolling, {}]) {
        const e = epg({ epgPolling });
        assert.equal(e.requestTimeoutMs, 0);
        assert.equal(e.cycleBudgetMs, 0);
        assert.equal(e.fullRefreshRetryMs, 0);
        assert.equal(e.silentStreamPollingMs, 0);
    }
    assert.equal(retry({ connectTimeoutMs: 5000 }).connectTimeoutMs, 5000);
    assert.equal(retry({ tunerBusyGraceMs: 120000 }).tunerBusyGraceMs, 120000);
    assert.equal(epg({ epgPolling: { requestTimeoutMs: 2000 } }).requestTimeoutMs, 2000);

    // 期限なし (0) は即時タイムアウトにしない
    const late = () => new Promise(resolve => setTimeout(() => resolve('ok'), 20));
    assert.equal(await withEpgReadDeadline(late, 0, 'no limit'), 'ok');
    await assert.rejects(withEpgReadDeadline(late, 1, 'limit'), /EPGReadTimeout/);
});

test('ドロップ詳細ログの行数は、未指定なら制限しない', async t => {
    const Model = load('operator/recording/DropCheckerModel').default;
    const dir = fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'drop-limit-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const logger = { getLogger: () => ({ system: { info() {}, warn() {}, error() {} } }) };
    for (const [name, recording, expected] of [['a.ts', {}, Infinity], ['b.ts', { dropDetailLogLimit: 5 }, 5]]) {
        const model = new Model(logger, { getConfig: () => ({ recording }) });
        const source = new stream.PassThrough();
        await model.start(dir, name, source);
        assert.equal(model.detailLimit, expected);
        source.end();
        await model.stop();
    }
});
