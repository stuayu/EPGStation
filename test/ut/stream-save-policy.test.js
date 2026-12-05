'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const StreamSavePolicy = require('../../dist/model/transfer/StreamSavePolicy').default;
const TransferPolicy = require('../../dist/model/transfer/TransferPolicy').default;

/** DTCP-IP の録画で、ストリーム保存を許可する条件を満たした入力 */
const allowed = {
    isDtcp: true,
    isRecordingProtected: true,
    isOriginal: true,
    isMoveOnly: false,
    moveSupport: 'unsupported',
};

test('canSaveStream: DTCP-IP の録画は、原本画質・移動専用でない・機器が Move 非対応と広告、のすべてを満たすときだけ true', () => {
    assert.equal(StreamSavePolicy.canSaveStream(allowed), true);
    assert.deepEqual(StreamSavePolicy.getBlockReasons(allowed), []);
});

test('canSaveStream: 機器が Move に対応している録画は許可しない (機器が想定する複製の経路は Move。Move は使わない)', () => {
    const input = { ...allowed, moveSupport: 'supported' };
    assert.equal(StreamSavePolicy.canSaveStream(input), false);
    assert.deepEqual(StreamSavePolicy.getBlockReasons(input), ['DEVICE_ACCEPTS_MOVE']);
});

test('canSaveStream: Move 対応が不明のときも許可しない (確かめられないものは許可しない)', () => {
    const input = { ...allowed, moveSupport: 'unknown' };
    assert.equal(StreamSavePolicy.canSaveStream(input), false);
    assert.deepEqual(StreamSavePolicy.getBlockReasons(input), ['MOVE_SUPPORT_UNKNOWN']);
});

test('canSaveStream: 原本画質と示されていない版 (変換版・不明) と、移動専用の版は許可しない', () => {
    assert.equal(StreamSavePolicy.canSaveStream({ ...allowed, isOriginal: false }), false);
    assert.equal(StreamSavePolicy.canSaveStream({ ...allowed, isOriginal: null }), false);
    assert.deepEqual(StreamSavePolicy.getBlockReasons({ ...allowed, isOriginal: null }), ['NOT_ORIGINAL_QUALITY']);
    assert.equal(StreamSavePolicy.canSaveStream({ ...allowed, isMoveOnly: true }), false);
    // 移動専用かが不明 (null) は、許可を妨げない (機器が移動専用と示していない)
    assert.equal(StreamSavePolicy.canSaveStream({ ...allowed, isMoveOnly: null }), true);
});

test('canSaveStream: 複数の理由は、すべて返す', () => {
    const reasons = StreamSavePolicy.getBlockReasons({
        isDtcp: true,
        isRecordingProtected: true,
        isOriginal: false,
        isMoveOnly: true,
        moveSupport: 'supported',
    });
    assert.deepEqual(reasons.sort(), ['DEVICE_ACCEPTS_MOVE', 'MOVE_ONLY_RESOURCE', 'NOT_ORIGINAL_QUALITY']);
});

test('canSaveStream: 保護されていない録画 (版も録画も保護なし) は、Move の対応にかかわらず許可する', () => {
    for (const moveSupport of ['supported', 'unsupported', 'unknown']) {
        assert.equal(
            StreamSavePolicy.canSaveStream({
                isDtcp: false,
                isRecordingProtected: false,
                isOriginal: null,
                isMoveOnly: null,
                moveSupport,
            }),
            true,
            moveSupport,
        );
    }
});

test('canSaveStream: 版は保護なしでも録画が保護ありなら許可しない (保護されているか確かめられない)', () => {
    const input = {
        isDtcp: false,
        isRecordingProtected: true,
        isOriginal: true,
        isMoveOnly: false,
        moveSupport: 'unsupported',
    };
    assert.equal(StreamSavePolicy.canSaveStream(input), false);
    assert.deepEqual(StreamSavePolicy.getBlockReasons(input), ['PROTECTION_UNCLEAR']);
});

const preview = overrides => ({
    mode: 'stream',
    isItem: true,
    isProtected: true,
    moveSupport: 'unsupported',
    protection: null,
    totalBytes: 1000,
    space: 'ok',
    ...overrides,
});

test('事前確認 (ストリーム保存): 許可の真偽だけを見て、許可しなければ作成を拒否する。コピー回数は見ない', () => {
    assert.deepEqual(TransferPolicy.evaluatePreview(preview({ streamSaveAllowed: true })).rejects, []);
    assert.deepEqual(TransferPolicy.evaluatePreview(preview({ streamSaveAllowed: false })).rejects, [
        'STREAM_SAVE_NOT_ALLOWED',
    ]);
    assert.deepEqual(TransferPolicy.evaluatePreview(preview({})).rejects, ['STREAM_SAVE_NOT_ALLOWED']);
    // 残りコピー 0 や不明でも、ストリーム保存はコピーを消費しないので警告も拒否も出さない
    for (const copyCount of [0, null]) {
        const result = TransferPolicy.evaluatePreview(
            preview({
                streamSaveAllowed: true,
                protection: { copyCount, known: copyCount !== null, source: 'metadata' },
            }),
        );
        assert.deepEqual(result.rejects, []);
        assert.equal(result.warnings.includes('LAST_MOVE'), false);
        assert.equal(result.warnings.includes('COPY_COUNT_UNKNOWN'), false);
    }
    // 保存先の容量の拒否は、ほかの方式と同じ
    assert.deepEqual(
        TransferPolicy.evaluatePreview(preview({ streamSaveAllowed: true, space: 'insufficient' })).rejects,
        ['INSUFFICIENT_SPACE'],
    );
});

test('再起動時の復旧 (ストリーム保存): 実行待ちは続け、途中のものは失敗にする (何も消費していないのでやり直せる)。Move のような要確認にはしない', () => {
    const job = state => ({ mode: 'stream', state, finalizeSent: false, sidecarTransferId: 't' });
    assert.equal(TransferPolicy.planRecovery(job('QUEUED')), 'requeue');
    for (const state of ['PREPARING', 'TRANSFERRING', 'VERIFYING', 'FINALIZING']) {
        assert.equal(TransferPolicy.planRecovery(job(state)), 'fail', state);
    }
    for (const state of ['COMPLETED', 'FAILED', 'CANCELLED', 'RECOVERY_REQUIRED']) {
        assert.equal(TransferPolicy.planRecovery(job(state)), 'keep', state);
    }
    // 比較: Move は FINALIZE が済んでいるかもしれないので、要確認 (recovery) になる
    assert.equal(
        TransferPolicy.planRecovery({ mode: 'move', state: 'FINALIZING', finalizeSent: true, sidecarTransferId: 't' }),
        'recovery',
    );
});
