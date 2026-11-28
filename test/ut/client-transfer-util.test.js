'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const { loadClientTs } = require('../support/clientTsLoader');

const transferUtil = loadClientTs(path.resolve(__dirname, '../../client/src/util/TransferUtil.ts'));
const warningUtil = loadClientTs(path.resolve(__dirname, '../../client/src/util/TransferWarningUtil.ts'));
const statusView = loadClientTs(path.resolve(__dirname, '../../client/src/util/DlnaStatusView.ts'));

const job = (overrides = {}) => ({
    id: 10,
    deviceId: 1,
    objectId: 'o',
    title: 't',
    mode: 'move',
    state: 'TRANSFERRING',
    totalBytes: 1000,
    transferredBytes: 250,
    outputPath: null,
    sha256: null,
    sidecarTransferId: null,
    finalizeSent: false,
    protectionBefore: null,
    protectionAfter: null,
    error: null,
    recordedId: null,
    attempts: 1,
    createdAt: 0,
    updatedAt: 0,
    startedAt: null,
    finishedAt: null,
    bytesPerSec: null,
    ...overrides,
});

test('進捗率は総量が分かるときだけ出し、0〜100 に収める', () => {
    assert.equal(transferUtil.calcTransferPercent(250, 1000), 25);
    assert.equal(transferUtil.calcTransferPercent(1200, 1000), 100);
    assert.equal(transferUtil.calcTransferPercent(10, null), null, '総量が不明なら進捗率を捏造しない');
    assert.equal(transferUtil.calcTransferPercent(10, 0), null);
});

test('残り時間は総量と速度が両方あるときだけ見積もり、完了済みは 0', () => {
    assert.equal(transferUtil.calcRemainingSeconds(250, 1000, 250), 3);
    assert.equal(transferUtil.calcRemainingSeconds(250, null, 250), null);
    assert.equal(transferUtil.calcRemainingSeconds(250, 1000, null), null);
    assert.equal(transferUtil.calcRemainingSeconds(250, 1000, 0), null);
    assert.equal(transferUtil.calcRemainingSeconds(1000, 1000, 100), 0);
    assert.equal(transferUtil.formatRemainingTime(null), '残り時間 —');
    assert.equal(transferUtil.formatRemainingTime(45), '残り 約 45 秒');
    assert.equal(transferUtil.formatRemainingTime(150), '残り 約 3 分');
    assert.equal(transferUtil.formatRemainingTime(3700), '残り 約 1 時間 2 分');
});

test('バイト数と速度の表示。不明は —', () => {
    assert.equal(transferUtil.formatTransferBytes(512), '512 B');
    assert.equal(transferUtil.formatTransferBytes(1536), '1.5 KB');
    assert.equal(transferUtil.formatTransferBytes(null), '—');
    assert.equal(transferUtil.formatBytesPerSec(2 * 1024 * 1024), '2.0 MB/s');
    assert.equal(transferUtil.formatBytesPerSec(0), '—');
    assert.equal(transferUtil.formatBytesPerSec(null), '—');
});

test('進捗通知は一致するジョブだけを書き換え、元の配列を変えない。総量が null なら既存の総量を残す', () => {
    const jobs = [job({ id: 1 }), job({ id: 2, totalBytes: 500 })];
    const result = transferUtil.mergeTransferProgress(jobs, {
        id: 2,
        state: 'FINALIZING',
        transferredBytes: 400,
        totalBytes: null,
        bytesPerSec: 80,
    });
    assert.equal(result.found, true);
    assert.equal(result.jobs[1].state, 'FINALIZING');
    assert.equal(result.jobs[1].transferredBytes, 400);
    assert.equal(result.jobs[1].totalBytes, 500);
    assert.equal(result.jobs[1].bytesPerSec, 80);
    assert.equal(result.jobs[0], jobs[0]);
    assert.equal(jobs[1].state, 'TRANSFERRING', '元の配列は変えない');

    const missing = transferUtil.mergeTransferProgress(jobs, { id: 99, state: 'TRANSFERRING', transferredBytes: 1, totalBytes: null, bytesPerSec: null });
    assert.equal(missing.found, false, '一覧に無いジョブは呼び出し側が取り直す');
});

test('取り消しは最終化 (finalizeSent) を送った後は不可で、理由を返す', () => {
    assert.equal(transferUtil.getCancelAvailability({ state: 'TRANSFERRING', finalizeSent: false }).available, true);
    const after = transferUtil.getCancelAvailability({ state: 'FINALIZING', finalizeSent: true });
    assert.equal(after.available, false);
    assert.match(after.reason, /最終化/u);
    assert.equal(transferUtil.getCancelAvailability({ state: 'COMPLETED', finalizeSent: false }).available, false);
});

test('再試行は失敗・取消のうち最終化を送っていないものだけ', () => {
    assert.equal(transferUtil.getRetryAvailability({ state: 'FAILED', finalizeSent: false }).available, true);
    assert.equal(transferUtil.getRetryAvailability({ state: 'CANCELLED', finalizeSent: false }).available, true);
    const sent = transferUtil.getRetryAvailability({ state: 'FAILED', finalizeSent: true });
    assert.equal(sent.available, false);
    assert.match(sent.reason, /コピー回数/u);
    assert.equal(transferUtil.getRetryAvailability({ state: 'TRANSFERRING', finalizeSent: false }).available, false);
});

test('要確認 (RECOVERY_REQUIRED) だけ手動解決できる', () => {
    assert.equal(transferUtil.getResolveAvailability({ state: 'RECOVERY_REQUIRED' }).available, true);
    assert.equal(transferUtil.getResolveAvailability({ state: 'FAILED' }).available, false);
});

test('受信の入力は IPv4 と 0.0.0.0 以外・ポート・名前・送信元を検証し、送信用の値にする', () => {
    const ok = transferUtil.buildReceiveBody({ address: ' 192.168.0.10 ', port: '57000', name: ' EPGStation ', sources: '192.168.0.20, 192.168.0.21' });
    assert.equal(ok.error, null);
    assert.deepEqual(ok.body, {
        interface: '192.168.0.10',
        port: 57000,
        name: 'EPGStation',
        allowedSources: ['192.168.0.20', '192.168.0.21'],
    });

    assert.match(transferUtil.buildReceiveBody({ address: '0.0.0.0', port: '57000', name: 'a', sources: '192.168.0.20' }).error, /IPv4/u);
    assert.match(transferUtil.buildReceiveBody({ address: '192.168.0.10', port: '70000', name: 'a', sources: '192.168.0.20' }).error, /ポート/u);
    assert.match(transferUtil.buildReceiveBody({ address: '192.168.0.10', port: '57000', name: ' ', sources: '192.168.0.20' }).error, /名前/u);
    assert.match(transferUtil.buildReceiveBody({ address: '192.168.0.10', port: '57000', name: 'a', sources: ' ' }).error, /1 つ以上/u);
    assert.match(transferUtil.buildReceiveBody({ address: '192.168.0.10', port: '57000', name: 'a', sources: '999.1.1.1' }).error, /IPv4/u);
});

test('警告は既知のコードだけを定義順に並べ、同意が無ければ作成の acknowledgeWarnings は false', () => {
    const entries = [
        { warnings: ['PROTECTED_RECORDING', 'UNKNOWN_CODE'] },
        { warnings: ['FINAL_MOVE'] },
        { warnings: ['FINAL_MOVE'] },
    ];
    const codes = warningUtil.collectWarningCodes(entries);
    assert.deepEqual(codes, ['FINAL_MOVE', 'PROTECTED_RECORDING']);

    const warnings = warningUtil.buildTransferWarnings(codes);
    assert.equal(warnings.length, 2);
    assert.match(warnings[0].title, /最後の移動/u);

    assert.equal(warningUtil.buildAcknowledgeWarnings(warnings, false), false);
    assert.equal(warningUtil.buildAcknowledgeWarnings(warnings, true), true);
    assert.equal(warningUtil.buildAcknowledgeWarnings([], false), true, '警告が無ければ確認すべきものは無い');

    assert.equal(warningUtil.canSubmitTransfer({ entryCount: 2, warnings, acknowledged: false, busy: false }), false);
    assert.equal(warningUtil.canSubmitTransfer({ entryCount: 2, warnings, acknowledged: true, busy: false }), true);
    assert.equal(warningUtil.canSubmitTransfer({ entryCount: 2, warnings, acknowledged: true, busy: true }), false);
    assert.equal(warningUtil.canSubmitTransfer({ entryCount: 0, warnings: [], acknowledged: false, busy: false }), false);
});

test('機能の表示モードは有効・無効・取得中・取得失敗を区別する', () => {
    assert.equal(statusView.resolveDlnaViewMode(null, false), 'loading');
    assert.equal(statusView.resolveDlnaViewMode(null, true), 'error');
    assert.equal(statusView.resolveDlnaViewMode({ enabled: false, state: 'disabled' }, false), 'disabled');
    assert.equal(statusView.resolveDlnaViewMode({ enabled: true, state: 'disabled' }, false), 'disabled');
    assert.equal(statusView.resolveDlnaViewMode({ enabled: true, state: 'error' }, false), 'ready');
});

test('受信 capability は sidecar と認証情報の有無で理由を分け、送信は常に無効', () => {
    const base = { enabled: true, state: 'running', sidecarRunning: true, dtcpCredentialsConfigured: true };
    assert.equal(statusView.resolveDlnaCapabilityView({ ...base }).sink.enabled, true);
    assert.match(statusView.resolveDlnaCapabilityView({ ...base, sidecarRunning: false }).sink.reason, /sidecar/u);
    assert.match(statusView.resolveDlnaCapabilityView({ ...base, dtcpCredentialsConfigured: false }).sink.reason, /認証情報/u);
    assert.match(statusView.resolveDlnaCapabilityView({ ...base, enabled: false, state: 'disabled' }).sink.reason, /無効/u);

    const source = statusView.resolveDlnaCapabilityView({ ...base }).source;
    assert.equal(source.enabled, false);
    assert.match(source.reason, /未実装/u);
});

test('機器探索と同期の結果を通知文にする (途中終了と失敗を完了と区別する)', () => {
    const completed = statusView.describeDlnaSyncResult({
        deviceId: 1,
        status: 'completed',
        reason: null,
        seenCount: 3,
        addedCount: 1,
        updatedCount: 1,
        unchangedCount: 1,
        staleCount: 0,
        truncated: false,
        durationMs: 10,
        syncedAt: 0,
    });
    assert.equal(completed.color, 'success');
    assert.match(completed.text, /追加 1/u);

    const partial = statusView.describeDlnaSyncResult({ ...completed, status: 'partial', reason: 'ITEM_LIMIT' });
    assert.equal(partial.color, 'warning');
    assert.match(partial.text, /ITEM_LIMIT/u);

    const failed = statusView.describeDlnaSyncResult({ ...completed, status: 'failed', reason: 'TIMEOUT' });
    assert.equal(failed.color, 'error');
    assert.match(failed.text, /失敗/u);

    const discover = statusView.describeDlnaDiscoverResult({ foundCount: 2, updatedCount: 1, offlineCount: 0, describeFailedCount: 1, discoveredAt: 0 });
    assert.match(discover, /2 台/u);
    assert.match(discover, /説明の取得に失敗/u);
});
