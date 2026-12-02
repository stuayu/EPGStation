'use strict';
require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const DlnaDtcpPlaybackModel = require('../../dist/model/dlna/playback/DlnaDtcpPlaybackModel').default;
const { DlnaSidecarError } = require('../../dist/model/dlna/sidecar/DlnaSidecarProtocol');

const PLAYBACK_ID = '11111111-2222-4333-8444-555555555555';
const OTHER_ID = '66666666-7777-4888-8999-aaaaaaaaaaaa';
const TOKEN = 'b'.repeat(64);
const LOCATION = 'http://10.0.0.1/device.xml';

function setup(options = {}) {
    const logs = [];
    const calls = [];
    const listeners = {};
    const sidecar = {
        restartCount: 0,
        running: true,
        pending: null,
        isRunning() {
            return this.running;
        },
        on(event, listener) {
            listeners[event] = listener;
        },
        async call(method, params) {
            calls.push({ method, params });
            if (options.callError) throw options.callError;
            if (method === 'stopPlayback') return { stopped: true };
            return { playbackId: params.playbackId };
        },
    };
    const sync = {
        async getPlaybackTarget(deviceId, itemId, resourceIndex) {
            if (options.target) return options.target;
            return { status: 'dtcp', location: LOCATION, objectId: 'obj', resourceIndex };
        },
    };
    const configuration = { getConfig: () => ({ dlna: { enabled: options.enabled !== false } }) };
    const logger = {
        getLogger: () => ({
            system: {
                info: message => logs.push(['info', message]),
                warn: message => logs.push(['warn', message]),
                error: message => logs.push(['error', message]),
                debug() {},
            },
        }),
    };
    const model = new DlnaDtcpPlaybackModel(configuration, sidecar, sync, logger);
    return { model, sidecar, calls, listeners, logs };
}

const option = (overrides = {}) => ({
    playbackId: PLAYBACK_ID,
    deviceId: 1,
    itemId: 2,
    resourceIndex: 1,
    feedPort: 50123,
    feedToken: TOKEN,
    ...overrides,
});

test('開始は sidecar の startPlayback だけを呼び、Move 系は呼ばない', async () => {
    const s = setup();
    await s.model.start(option());
    assert.deepEqual(
        s.calls.map(c => c.method),
        ['startPlayback'],
    );
    assert.deepEqual(s.calls[0].params, {
        playbackId: PLAYBACK_ID,
        location: LOCATION,
        objectId: 'obj',
        resourceIndex: 1,
        feedPort: 50123,
        feedToken: TOKEN,
        timeRange: null,
    });
});

test('時間範囲は sidecar の startPlayback へそのまま渡す', async () => {
    const s = setup();
    await s.model.start(option({ timeRange: { startMs: 60000, endMs: 120000 } }));
    assert.deepEqual(s.calls[0].params.timeRange, { startMs: 60000, endMs: 120000 });
    const open = setup();
    await open.model.start(option({ timeRange: { startMs: 0, endMs: null } }));
    assert.deepEqual(open.calls[0].params.timeRange, { startMs: 0, endMs: null });
});

test('不正な時間範囲は sidecar に触れず拒否し、枠も残さない', async () => {
    const s = setup();
    const bad = [
        { startMs: -1, endMs: null },
        { startMs: 1.5, endMs: null },
        { startMs: 5, endMs: 5 },
        { startMs: 10, endMs: 5 },
        { startMs: 0 },
        { startMs: '0', endMs: null },
        'x',
    ];
    for (const timeRange of bad) {
        await assert.rejects(s.model.start(option({ timeRange })), { message: 'DlnaPlaybackInvalid' });
    }
    assert.deepEqual(s.calls, []);
    // 拒否した要求が同じ再生 ID の枠を占めていない
    await s.model.start(option());
});

test('不正な開始要求は sidecar に触れず拒否する', async () => {
    const s = setup();
    const bad = [
        option({ playbackId: 'not-a-uuid' }),
        option({ feedToken: 'B'.repeat(64) }),
        option({ feedToken: 'b'.repeat(63) }),
        option({ feedPort: 0 }),
        option({ feedPort: 65536 }),
        option({ resourceIndex: 0 }),
        option({ deviceId: 1.5 }),
        null,
    ];
    for (const value of bad) {
        await assert.rejects(s.model.start(value), { message: 'DlnaPlaybackInvalid' });
    }
    assert.deepEqual(s.calls, []);
});

test('DLNA 無効なら開始しない', async () => {
    const s = setup({ enabled: false });
    await assert.rejects(s.model.start(option()), { message: 'DlnaDisabled' });
    assert.deepEqual(s.calls, []);
});

test('同時に動かせるのは 2 件まで。3 件目は busy (接続先の解決より前に枠で止める)', async () => {
    const s = setup();
    const releases = [];
    s.sidecar.call = (method, params) =>
        new Promise(resolve => {
            releases.push(() => resolve({ playbackId: params.playbackId }));
        });
    const first = s.model.start(option({ playbackId: PLAYBACK_ID }));
    const second = s.model.start(option({ playbackId: OTHER_ID }));
    await assert.rejects(
        s.model.start(option({ playbackId: '77777777-8888-4999-8aaa-bbbbbbbbbbbb' })),
        { message: 'DlnaPlaybackBusy' },
    );
    // 2 件とも sidecar の応答を待つ間に 3 件目が来ても、枠は 2 件分だけ
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(releases.length, 2);
    releases.forEach(release => release());
    await Promise.all([first, second]);
});

test('同じ playbackId の二重開始は拒否する', async () => {
    const s = setup();
    let release;
    s.sidecar.call = () => new Promise(resolve => (release = () => resolve({ playbackId: PLAYBACK_ID })));
    const first = s.model.start(option());
    await assert.rejects(s.model.start(option()), { message: 'DlnaPlaybackDuplicate' });
    release();
    await first;
});

test('DTCP-IP の版でなければ開始しない (枠は解放される)', async () => {
    const s = setup({ target: { status: 'notDtcp' } });
    await assert.rejects(s.model.start(option()), { message: 'DlnaPlaybackUnavailable' });
    assert.deepEqual(s.calls, []);
    s.model.sync.getPlaybackTarget = async (d, i, r) => ({ status: 'dtcp', location: LOCATION, objectId: 'o', resourceIndex: r });
    await s.model.start(option());
    assert.equal(s.calls.length, 1);
});

test('sidecar の失敗は枠を解放し、コードだけをログへ出す (URL・トークンを出さない)', async () => {
    const s = setup({ callError: new DlnaSidecarError('DLNA_ERROR', `failed at ${LOCATION}?token=secret-value`) });
    await assert.rejects(s.model.start(option()), { message: 'DlnaPlaybackUnavailable' });
    assert.equal(s.logs.length, 1);
    assert.match(s.logs[0][1], /DLNA_ERROR/);
    const dumped = JSON.stringify(s.logs);
    assert.equal(dumped.includes('secret-value'), false);
    assert.equal(dumped.includes(TOKEN), false);
    assert.equal(dumped.includes('10.0.0.1'), false);
    // 枠が戻っているので、2 件目も開始できる
    s.sidecar.call = async (method, params) => ({ playbackId: params.playbackId });
    await s.model.start(option({ playbackId: OTHER_ID }));
});

test('playback 通知の終了でセッションを閉じて枠を返す。通知には ID を出さない', async () => {
    const s = setup();
    await s.model.start(option());
    // 上限まで埋める
    await s.model.start(option({ playbackId: OTHER_ID }));
    await assert.rejects(
        s.model.start(option({ playbackId: '77777777-8888-4999-8aaa-bbbbbbbbbbbb' })),
        { message: 'DlnaPlaybackBusy' },
    );
    s.listeners.playback({ event: 'playback', playbackId: PLAYBACK_ID, state: 'COMPLETED', bytes: 42 });
    await s.model.start(option({ playbackId: '77777777-8888-4999-8aaa-bbbbbbbbbbbb' }));
    assert.match(s.logs.at(-1)[1], /COMPLETED, 42 bytes/);
    assert.equal(JSON.stringify(s.logs).includes(PLAYBACK_ID), false);
});

test('stop は sidecar に停止を依頼し、存在しなければ何もしない', async () => {
    const s = setup();
    assert.equal(await s.model.stop(PLAYBACK_ID), false);
    assert.deepEqual(s.calls, []);
    await s.model.start(option());
    assert.equal(await s.model.stop(PLAYBACK_ID), true);
    assert.deepEqual(
        s.calls.filter(c => c.method === 'stopPlayback').map(c => c.params),
        [{ playbackId: PLAYBACK_ID }],
    );
    assert.equal(await s.model.stop('not-a-uuid'), false);
});

test('sidecar が再起動したら前の世代のセッションは掃除して枠を空ける', async () => {
    const s = setup();
    await s.model.start(option());
    await s.model.start(option({ playbackId: OTHER_ID }));
    s.sidecar.restartCount = 1;
    await s.model.start(option({ playbackId: '77777777-8888-4999-8aaa-bbbbbbbbbbbb' }));
    assert.equal(s.model.sessions.size, 1);
});

test('sidecar が止まっている間の開始は既存のセッションを掃除し、sidecar へ依頼して失敗させる', async () => {
    const s = setup();
    await s.model.start(option());
    assert.equal(s.model.sessions.size, 1);
    s.sidecar.running = false;
    s.sidecar.call = async () => {
        throw new DlnaSidecarError('SIDECAR_NOT_RUNNING', 'not running');
    };
    await assert.rejects(s.model.start(option({ playbackId: OTHER_ID })), { message: 'DlnaPlaybackUnavailable' });
    assert.equal(s.model.sessions.size, 0);
});
