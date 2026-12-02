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

test('要確認 (RECOVERY_REQUIRED) の Move だけ再開できる。受信ジョブと他の状態は理由つきで拒否する', () => {
    assert.deepEqual(transferUtil.getResumeAvailability({ state: 'RECOVERY_REQUIRED', mode: 'move' }), { available: true, reason: null });
    for (const state of ['QUEUED', 'PREPARING', 'TRANSFERRING', 'FINALIZING', 'VERIFYING', 'COMPLETED', 'FAILED', 'CANCELLED']) {
        const result = transferUtil.getResumeAvailability({ state, mode: 'move' });
        assert.equal(result.available, false, state);
        assert.match(result.reason, /要確認/u, state);
    }
    const receive = transferUtil.getResumeAvailability({ state: 'RECOVERY_REQUIRED', mode: 'receive' });
    assert.equal(receive.available, false);
    assert.match(receive.reason, /ダビング受信/u);
});

test('再開の失敗は原因ごとの文言にし、内部の詳細を出さない', () => {
    assert.match(transferUtil.describeResumeFailure(409, 'RESUME_UNAVAILABLE'), /再開に必要な情報/u);
    assert.match(transferUtil.describeResumeFailure(409, 'DEVICE_BUSY'), /別の転送/u);
    assert.match(transferUtil.describeResumeFailure(409, 'NOT_RESUMABLE'), /再開できません/u);
    assert.match(transferUtil.describeResumeFailure(503, 'SIDECAR_UNAVAILABLE'), /通信用プロセス/u);
    for (const [status, code] of [[500, 'TransferOperationFailed'], [null, null], [404, 'TRANSFER_NOT_FOUND']]) {
        assert.equal(transferUtil.describeResumeFailure(status, code), '再開を開始できませんでした');
    }
});

test('ダビング受信の開始は待受アドレスだけを検証し、サーバが受ける形にする (ポート・名前・送信元はサーバ側で決まる)', () => {
    const ok = transferUtil.buildReceiveStartBody({ address: ' 192.168.0.10 ' });
    assert.equal(ok.error, null);
    assert.deepEqual(ok.body, { interface: '192.168.0.10' });

    assert.match(transferUtil.buildReceiveStartBody({ address: '0.0.0.0' }).error, /IPv4/u);
    assert.match(transferUtil.buildReceiveStartBody({ address: '999.1.1.1' }).error, /IPv4/u);
    assert.match(transferUtil.buildReceiveStartBody({ address: '' }).error, /IPv4/u);
});

test('受信状態は待受先・ポート・受け入れ台数を 1 行にする', () => {
    const text = transferUtil.describeReceiveStatus({
        receiveId: 'rcv-1',
        interface: '192.168.0.10',
        port: 57000,
        baseUrl: null,
        allowedSourceCount: 2,
        startedAt: 0,
    });
    assert.equal(text, '待受 192.168.0.10:57000 ・ 登録済みの録画機 2 台から受け入れ中');
});

test('警告は既知のコードだけを定義順に並べ、同意が無ければ作成の acknowledgeWarnings は false', () => {
    const items = [
        { warnings: ['PROTECTED_RECORDING', 'UNKNOWN_CODE'] },
        { warnings: ['LAST_MOVE'] },
        { warnings: ['LAST_MOVE', 'SIZE_UNKNOWN'] },
    ];
    const codes = warningUtil.collectWarningCodes(items);
    assert.deepEqual(codes, ['LAST_MOVE', 'PROTECTED_RECORDING', 'SIZE_UNKNOWN']);

    const warnings = warningUtil.buildTransferWarnings(codes);
    assert.equal(warnings.length, 3);
    assert.match(warnings[0].title, /最後の移動/u);
    assert.deepEqual(
        warnings.map(warning => warning.code),
        ['LAST_MOVE', 'PROTECTED_RECORDING', 'SIZE_UNKNOWN'],
    );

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

test('サーバの capability (GET /api/dlna/status) があればそれを優先し、無い古い応答だけ状態から再現する', () => {
    const serverNotReady = {
        enabled: true,
        state: 'running',
        sidecarRunning: true,
        dtcpCredentialsConfigured: false,
        capability: {
            dtcpSink: false,
            dtcpSinkReason: { code: 'CREDENTIALS_MISSING', message: 'サーバの受信理由' },
            dtcpSource: false,
            dtcpSourceReason: { code: 'SOURCE_NOT_IMPLEMENTED', message: 'サーバの送信理由' },
        },
    };
    const view = statusView.resolveDlnaCapabilityView(serverNotReady);
    assert.equal(view.sink.enabled, false);
    assert.equal(view.sink.reason, 'サーバの受信理由');
    assert.equal(view.source.reason, 'サーバの送信理由');

    // サーバが使えると返せば、画面の再現 (送信は常に無効) ではなくサーバの値になる
    const serverReady = {
        ...serverNotReady,
        capability: { dtcpSink: true, dtcpSinkReason: null, dtcpSource: true, dtcpSourceReason: null },
    };
    const ready = statusView.resolveDlnaCapabilityView(serverReady);
    assert.equal(ready.sink.enabled, true);
    assert.equal(ready.sink.reason, null);
    assert.equal(ready.source.enabled, true);
    assert.equal(ready.source.reason, null);

    const legacy = statusView.resolveDlnaCapabilityView({ enabled: true, state: 'running', sidecarRunning: true, dtcpCredentialsConfigured: false });
    assert.match(legacy.sink.reason, /認証情報/u);
    assert.equal(legacy.source.enabled, false);
});

test('事前確認の拒否理由を表示文にし、同じ理由は 1 つにする', () => {
    assert.deepEqual(warningUtil.describeRejects(['INSUFFICIENT_SPACE', 'INSUFFICIENT_SPACE', 'NOT_AN_ITEM']), [
        '保存先の空き容量が足りません',
        'フォルダは転送できません',
    ]);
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
