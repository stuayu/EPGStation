'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {
    DLNA_SIDECAR_ERROR_CODE,
    DLNA_SIDECAR_PROTOCOL_VERSION,
    DlnaSidecarError,
    parseDlnaSidecarLine,
} = require('../../dist/model/dlna/sidecar/DlnaSidecarProtocol');

const transferEvent = {
    event: 'transfer',
    transferId: 'tr-1',
    state: 'TRANSFERRING',
    bytes: 1024,
    total: null,
    finalizeSent: false,
};

test('プロトコルのバージョンは 1 で、クライアント側のエラーコードは SIDECAR_ で始まる', () => {
    assert.equal(DLNA_SIDECAR_PROTOCOL_VERSION, 1);
    for (const code of Object.values(DLNA_SIDECAR_ERROR_CODE)) {
        assert.match(code, /^SIDECAR_/);
    }
});

test('result の応答は id と result を返す', () => {
    const message = parseDlnaSidecarLine(JSON.stringify({ id: 7, result: { protocolVersion: 1 } }));

    assert.deepEqual(message, { kind: 'result', id: 7, result: { protocolVersion: 1 } });
});

test('error の応答は code・message・data を保つ', () => {
    const message = parseDlnaSidecarLine(
        JSON.stringify({ id: 8, error: { code: 'NO_DEVICE', message: 'not found', data: { retry: true, n: 2, none: null } } })
    );

    assert.deepEqual(message, {
        kind: 'error',
        id: 8,
        error: { code: 'NO_DEVICE', message: 'not found', data: { retry: true, n: 2, none: null } },
    });
});

test('error に data が無ければ data は付かない', () => {
    const message = parseDlnaSidecarLine(JSON.stringify({ id: 9, error: { code: 'X', message: 'y' } }));

    assert.deepEqual(message, { kind: 'error', id: 9, error: { code: 'X', message: 'y' } });
    assert.equal('data' in message.error, false);
});

test('error の code または message が文字列でなければ malformed', () => {
    assert.deepEqual(parseDlnaSidecarLine(JSON.stringify({ id: 10, error: { code: 1, message: 'y' } })), { kind: 'malformed', id: 10 });
    assert.deepEqual(parseDlnaSidecarLine(JSON.stringify({ id: 11, error: { code: 'X' } })), { kind: 'malformed', id: 11 });
});

test('id はあるが result も error も無い応答は malformed', () => {
    assert.deepEqual(parseDlnaSidecarLine(JSON.stringify({ id: 12 })), { kind: 'malformed', id: 12 });
});

test('整数でない id は応答として扱わない (null で破棄される)', () => {
    assert.equal(parseDlnaSidecarLine(JSON.stringify({ id: 1.5, result: {} })), null);
    assert.equal(parseDlnaSidecarLine(JSON.stringify({ id: '3', result: {} })), null);
});

test('転送通知は notification として返す', () => {
    const message = parseDlnaSidecarLine(JSON.stringify(transferEvent));

    assert.equal(message.kind, 'notification');
    assert.deepEqual(message.notification, transferEvent);
});

test('転送通知の state が未知・total が欠落・finalizeSent が無い場合は無視する', () => {
    assert.deepEqual(parseDlnaSidecarLine(JSON.stringify({ ...transferEvent, state: 'DONE' })), { kind: 'ignored' });
    const withoutTotal = { ...transferEvent };
    delete withoutTotal.total;
    assert.deepEqual(parseDlnaSidecarLine(JSON.stringify(withoutTotal)), { kind: 'ignored' });
    const withoutFinalize = { ...transferEvent };
    delete withoutFinalize.finalizeSent;
    assert.deepEqual(parseDlnaSidecarLine(JSON.stringify(withoutFinalize)), { kind: 'ignored' });
});

test('転送以外の通知は無視する', () => {
    assert.deepEqual(parseDlnaSidecarLine(JSON.stringify({ event: 'discovered', udn: 'x' })), { kind: 'ignored' });
});

test('JSON として不正な行・配列・id も event も無いオブジェクトは null (破棄する)', () => {
    assert.equal(parseDlnaSidecarLine('{broken'), null);
    assert.equal(parseDlnaSidecarLine('[1,2]'), null);
    assert.equal(parseDlnaSidecarLine('"text"'), null);
    assert.equal(parseDlnaSidecarLine('{"hello":1}'), null);
});

test('DlnaSidecarError は code と data を持ち、name は DlnaSidecarError になる', () => {
    const error = new DlnaSidecarError(DLNA_SIDECAR_ERROR_CODE.TIMEOUT, 'timeout', { n: 1 });

    assert.ok(error instanceof Error);
    assert.equal(error.name, 'DlnaSidecarError');
    assert.equal(error.code, 'SIDECAR_TIMEOUT');
    assert.equal(error.message, 'timeout');
    assert.deepEqual(error.data, { n: 1 });
});

test('再生の終了通知は playback として解析し、転送通知とは混ぜない', () => {
    const { parseDlnaSidecarLine } = require('../../dist/model/dlna/sidecar/DlnaSidecarProtocol');
    const playback = parseDlnaSidecarLine(
        JSON.stringify({ event: 'playback', playbackId: 'p1', state: 'FAILED', bytes: 5, error: { code: 'DLNA_ERROR', message: 'x' } }),
    );
    assert.equal(playback.kind, 'playback');
    assert.equal(playback.notification.state, 'FAILED');
    // 状態が不正な再生通知は無視する
    assert.equal(
        parseDlnaSidecarLine(JSON.stringify({ event: 'playback', playbackId: 'p1', state: 'RUNNING', bytes: 0 })).kind,
        'ignored',
    );
    // 結果の応答は従来どおり
    assert.equal(parseDlnaSidecarLine(JSON.stringify({ id: 3, result: { playbackId: 'p1' } })).kind, 'result');
});
