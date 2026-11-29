'use strict';
require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const {
    canTransitTransfer,
    assertTransferTransition,
    isUnfinishedTransferState,
    isTerminalTransferState,
} = require('../../dist/model/transfer/TransferStateMachine');
const { transferErrorStatus, TRANSFER_STATES, UNFINISHED_TRANSFER_STATES, TERMINAL_TRANSFER_STATES, TransferError } = require('../../dist/model/transfer/TransferTypes');

test('転送の正常系の遷移は許され、終了状態から勝手に戻れない', () => {
    assert.equal(canTransitTransfer('QUEUED', 'PREPARING'), true);
    assert.equal(canTransitTransfer('PREPARING', 'TRANSFERRING'), true);
    assert.equal(canTransitTransfer('TRANSFERRING', 'VERIFYING'), true);
    assert.equal(canTransitTransfer('VERIFYING', 'COMPLETED'), true);
    assert.equal(canTransitTransfer('COMPLETED', 'QUEUED'), false);
    assert.equal(canTransitTransfer('COMPLETED', 'FAILED'), false);
});

test('再試行は FAILED / CANCELLED から QUEUED へ、取り込みのやり直しは FAILED から VERIFYING へ戻せる', () => {
    assert.equal(canTransitTransfer('FAILED', 'QUEUED'), true);
    assert.equal(canTransitTransfer('CANCELLED', 'QUEUED'), true);
    assert.equal(canTransitTransfer('FAILED', 'VERIFYING'), true);
    assert.equal(canTransitTransfer('FAILED', 'TRANSFERRING'), false);
});

test('取り消した後に機器が完了していたら確認待ちへ送れる。確認待ちから完了・失敗・取り込みへ進める', () => {
    assert.equal(canTransitTransfer('CANCELLED', 'RECOVERY_REQUIRED'), true);
    assert.equal(canTransitTransfer('RECOVERY_REQUIRED', 'COMPLETED'), true);
    assert.equal(canTransitTransfer('RECOVERY_REQUIRED', 'FAILED'), true);
    assert.equal(canTransitTransfer('RECOVERY_REQUIRED', 'VERIFYING'), true);
    assert.equal(canTransitTransfer('RECOVERY_REQUIRED', 'QUEUED'), false);
});

test('表に無い遷移は INVALID_TRANSITION で拒否する', () => {
    assert.throws(() => assertTransferTransition('QUEUED', 'COMPLETED'), { code: 'INVALID_TRANSITION' });
    assert.doesNotThrow(() => assertTransferTransition('TRANSFERRING', 'FINALIZING'));
});

test('未完了と終了の分類は全状態を重複なく覆う', () => {
    assert.equal(UNFINISHED_TRANSFER_STATES.length + TERMINAL_TRANSFER_STATES.length, TRANSFER_STATES.length);
    for (const state of TRANSFER_STATES) {
        assert.notEqual(isUnfinishedTransferState(state), isTerminalTransferState(state), state);
    }
    assert.equal(isUnfinishedTransferState('RECOVERY_REQUIRED'), true);
    assert.equal(isTerminalTransferState('CANCELLED'), true);
});

test('API のエラーコードは状態に応じた HTTP ステータスへ変換し、未知のコードは 500', () => {
    assert.equal(transferErrorStatus('TRANSFER_NOT_FOUND'), 404);
    assert.equal(transferErrorStatus('DEVICE_NOT_FOUND'), 404);
    assert.equal(transferErrorStatus('INVALID_MODE'), 400);
    assert.equal(transferErrorStatus('FINALIZE_SENT'), 409);
    assert.equal(transferErrorStatus('SIDECAR_UNAVAILABLE'), 503);
    assert.equal(transferErrorStatus('IPCTimeout'), 500);
    const error = new TransferError('ALREADY_UNFINISHED', 409, 'job 3');
    assert.equal(error.message, 'ALREADY_UNFINISHED');
    assert.equal(error.detail, 'job 3');
});
