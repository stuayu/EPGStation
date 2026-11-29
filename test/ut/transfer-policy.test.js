'use strict';
require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const TransferPolicy = require('../../dist/model/transfer/TransferPolicy').default;
const { resolveTransferConfig } = require('../../dist/model/transfer/TransferConfig');
const { parseTransferProtection, parseTransferMeta, toTransferJobView } = require('../../dist/model/transfer/TransferJobView');

const known = copyCount => ({ copyCount, known: true, source: 'metadata' });
const unknown = { copyCount: null, known: false, source: '' };
const base = { mode: 'move', isItem: true, isProtected: false, moveSupport: 'supported', protection: known(3), totalBytes: 1000, space: 'ok' };

test('残りコピー 0 の移動は最後の Move として警告し、コピーは拒否する', () => {
    const last = TransferPolicy.evaluatePreview({ ...base, protection: known(0) });
    assert.deepEqual(last.warnings, ['LAST_MOVE']);
    assert.deepEqual(last.rejects, []);

    const copy = TransferPolicy.evaluatePreview({ ...base, mode: 'copy', protection: known(0) });
    assert.ok(copy.rejects.includes('COPY_NOT_ALLOWED'));
    assert.ok(copy.rejects.includes('COPY_NOT_IMPLEMENTED'));
});

test('残りコピー回数が不明 (known false / null) は 0 と区別して警告にする', () => {
    const move = TransferPolicy.evaluatePreview({ ...base, protection: unknown });
    assert.deepEqual(move.warnings, ['COPY_COUNT_UNKNOWN']);
    assert.deepEqual(move.rejects, []);
    assert.equal(TransferPolicy.readCopyCount(unknown), null);
    assert.equal(TransferPolicy.readCopyCount(known(0)), 0);
    assert.equal(TransferPolicy.readCopyCount(null), null);
});

test('保護録画は警告し、容量不足と Move 不可は拒否する', () => {
    const protectedRec = TransferPolicy.evaluatePreview({ ...base, isProtected: true, protection: known(2) });
    assert.deepEqual(protectedRec.warnings, ['PROTECTED_RECORDING']);

    const insufficient = TransferPolicy.evaluatePreview({ ...base, space: 'insufficient' });
    assert.deepEqual(insufficient.rejects, ['INSUFFICIENT_SPACE']);

    const noDir = TransferPolicy.evaluatePreview({ ...base, space: 'no-dir' });
    assert.deepEqual(noDir.rejects, ['NO_RECORDED_DIR']);

    const unsupported = TransferPolicy.evaluatePreview({ ...base, moveSupport: 'unsupported' });
    assert.deepEqual(unsupported.rejects, ['MOVE_NOT_SUPPORTED']);
});

test('容量を推定できないときと空き容量を取れないときは拒否せず警告にする', () => {
    const result = TransferPolicy.evaluatePreview({ ...base, totalBytes: null, space: 'unknown' });
    assert.deepEqual(result.rejects, []);
    assert.deepEqual(result.warnings.sort(), ['SIZE_UNKNOWN', 'SPACE_UNKNOWN']);
});

test('コンテナ (フォルダ) は転送できない', () => {
    assert.deepEqual(TransferPolicy.evaluatePreview({ ...base, isItem: false }).rejects, ['NOT_AN_ITEM']);
});

test('再起動後の復旧: 機器へ何も送っていなければ再転送の候補、FINALIZE 後は確認待ち、受信は再開できない', () => {
    const plan = TransferPolicy.planRecovery;
    assert.equal(plan({ mode: 'move', state: 'QUEUED', finalizeSent: false, sidecarTransferId: null }), 'requeue');
    assert.equal(plan({ mode: 'move', state: 'PREPARING', finalizeSent: false, sidecarTransferId: null }), 'requeue');
    assert.equal(plan({ mode: 'move', state: 'PREPARING', finalizeSent: false, sidecarTransferId: 'job-1-a1' }), 'resume');
    assert.equal(plan({ mode: 'move', state: 'TRANSFERRING', finalizeSent: false, sidecarTransferId: 'job-1-a1' }), 'resume');
    assert.equal(plan({ mode: 'move', state: 'TRANSFERRING', finalizeSent: true, sidecarTransferId: 'job-1-a1' }), 'recovery');
    assert.equal(plan({ mode: 'move', state: 'FINALIZING', finalizeSent: false, sidecarTransferId: 'x' }), 'recovery');
    assert.equal(plan({ mode: 'move', state: 'VERIFYING', finalizeSent: true, sidecarTransferId: 'x' }), 'recovery');
    assert.equal(plan({ mode: 'move', state: 'RECOVERY_REQUIRED', finalizeSent: true, sidecarTransferId: 'x' }), 'keep');
    assert.equal(plan({ mode: 'move', state: 'COMPLETED', finalizeSent: true, sidecarTransferId: 'x' }), 'keep');
    assert.equal(plan({ mode: 'receive', state: 'TRANSFERRING', finalizeSent: false, sidecarTransferId: 'rcv' }), 'fail');
    assert.equal(plan({ mode: 'receive', state: 'TRANSFERRING', finalizeSent: true, sidecarTransferId: 'rcv' }), 'recovery');
});

test('保存先ファイル名は番組名を安全にし、ジョブ id と試行番号で一意にする', () => {
    assert.equal(TransferPolicy.buildOutputFileName('朝の番組: 第1話/前編', 7, 2), '朝の番組_ 第1話_前編-j7-a2.ts');
    assert.equal(TransferPolicy.buildOutputFileName('  ..hidden. ', 8, 1), 'hidden-j8-a1.ts');
    assert.equal(TransferPolicy.buildOutputFileName('', 9, 1), 'recording-j9-a1.ts');
    const long = TransferPolicy.sanitizeFileNameTitle('あ'.repeat(200));
    assert.equal(Array.from(long).length, TransferPolicy.FILE_NAME_TITLE_MAX_LENGTH);
    assert.equal(TransferPolicy.sanitizeFileNameTitle('a\u0001b<c>'), 'a_b_c_');
});

test('機器の場所から LAN の IPv4 だけを送信元として取り出す', () => {
    const hosts = TransferPolicy.extractDeviceIPv4Addresses([
        'http://192.168.0.20:8080/device.xml',
        'http://192.168.0.20:49152/desc.xml',
        'http://recorder.local/device.xml',
        'not a url',
        'http://10.0.0.5/x',
    ]);
    assert.deepEqual(hosts, ['192.168.0.20', '10.0.0.5']);
});

test('進捗の速度は時間が戻った・間隔が無いときは 0', () => {
    assert.equal(TransferPolicy.calcBytesPerSec(0, 0, 2000, 1000), 2000);
    assert.equal(TransferPolicy.calcBytesPerSec(100, 1000, 50, 2000), 0);
    assert.equal(TransferPolicy.calcBytesPerSec(0, 1000, 10, 1000), 0);
});

test('転送設定は既定値を埋め、範囲へ丸める', () => {
    assert.deepEqual(resolveTransferConfig(undefined), {
        maxConcurrent: 1,
        waitWhileRecordingCount: 1,
        finalizeDelaySec: 0,
        receivePort: 57000,
    });
    const clamped = resolveTransferConfig({ maxConcurrent: 99, waitWhileRecordingCount: -3, finalizeDelaySec: 500, receivePort: 0 });
    assert.equal(clamped.maxConcurrent, 4);
    assert.equal(clamped.waitWhileRecordingCount, 0);
    assert.equal(clamped.finalizeDelaySec, 60);
    assert.equal(clamped.receivePort, 1);
    assert.equal(resolveTransferConfig({ maxConcurrent: 'x' }).maxConcurrent, 1);
});

test('DB の JSON 列は壊れていても例外にせず null として扱い、API 表現へ変換する', () => {
    assert.equal(parseTransferProtection('{broken'), null);
    assert.deepEqual(parseTransferProtection('{"copyCount":2,"known":true,"source":"metadata"}'), { copyCount: 2, known: true, source: 'metadata' });
    // known が false なら copyCount は読まない (不明を 0 と捏造しない)
    assert.deepEqual(parseTransferProtection('{"copyCount":0,"known":false,"source":""}'), { copyCount: null, known: false, source: '' });
    assert.equal(parseTransferMeta(null), null);
    assert.equal(parseTransferMeta('[oops'), null);
    const view = toTransferJobView({
        id: 1, deviceId: 2, objectId: 'o', resourceIndex: null, title: 't', mode: 'move', state: 'QUEUED',
        totalBytes: '1024', transferredBytes: 0, outputPath: null, sha256: null, finalizeSent: 0,
        protectionBefore: null, protectionAfter: null, meta: '{"channelName":"NHK"}', error: null, recordedId: null,
        attempts: 1, createdAt: '5', updatedAt: '6', startedAt: null, finishedAt: null,
    });
    assert.equal(view.totalBytes, 1024);
    assert.equal(view.createdAt, 5);
    assert.equal(view.meta.channelName, 'NHK');
    assert.equal(view.finalizeSent, false);
});

test('Move 対応の三値: unsupported だけ拒否し、unknown (省略・旧キャッシュ) は拒否しない', () => {
    const unknown = TransferPolicy.evaluatePreview({ ...base, moveSupport: 'unknown' });
    assert.deepEqual(unknown.rejects, [], '省略は非対応の証拠にしない');
    assert.equal(unknown.rejects.includes('MOVE_NOT_SUPPORTED'), false);

    const supported = TransferPolicy.evaluatePreview({ ...base, moveSupport: 'supported' });
    assert.deepEqual(supported.rejects, []);
});

test('保存済みメタデータの moveSupport を読む: 新キーが無い旧キャッシュは unknown、旧 boolean から推定しない', () => {
    assert.equal(TransferPolicy.readMoveSupportStatus({ status: 'supported', source: 'protocol_info' }), 'supported');
    assert.equal(TransferPolicy.readMoveSupportStatus({ status: 'unsupported', source: 'protocol_info' }), 'unsupported');
    assert.equal(TransferPolicy.readMoveSupportStatus({ status: 'unknown', source: null }), 'unknown');
    assert.equal(TransferPolicy.readMoveSupportStatus(undefined), 'unknown', '旧キャッシュ (キー無し)');
    assert.equal(TransferPolicy.readMoveSupportStatus(null), 'unknown');
    assert.equal(TransferPolicy.readMoveSupportStatus('supported'), 'unknown', '形が違えば unknown');
    assert.equal(TransferPolicy.readMoveSupportStatus({ status: 'bogus' }), 'unknown');
});
