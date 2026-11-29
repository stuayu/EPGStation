'use strict';
require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const PlaybackSessionManageModel = require('../../dist/model/service/playback/PlaybackSessionManageModel').default;
const { redactPlaybackDiagnostic, appendStderrTail, redactStderrTail } = require('../../dist/model/service/playback/PlaybackDiagnosticRedaction');
const event = { origin: 'server', severity: 'info', certainty: 'confirmed', errorCode: 'STREAM_STARTED', message: '開始', recoverable: false, retryable: false, resolved: false };
const create = () => { const sent = []; return [new PlaybackSessionManageModel({ notifyPlaybackDiagnostic: (e, u) => sent.push([e, u]) }), sent]; };

test('バックエンドは世代ごとに保持し明示値を優先する', () => {
    const [m] = create();
    const { playbackSessionId: id } = m.begin(undefined, null);
    m.attachBackend(id, 1, 'backup');
    m.begin(id, null);
    assert.equal(m.emit(id, 1, event).backendId, 'backup');
    assert.equal(m.emit(id, 2, event).backendId, 'default');
    assert.equal(m.emit(id, 1, { ...event, backendId: 'explicit' }).backendId, 'explicit');
});

test('同じ所有者の再開始で世代を進め、診断は世代と streamId を保つ', () => {
    const [m, sent] = create();
    const first = m.begin(undefined, 1);
    m.attachStream(first.playbackSessionId, 1, 7);
    const second = m.begin(first.playbackSessionId, 1);
    m.attachStream(first.playbackSessionId, 2, 8);
    m.emit(first.playbackSessionId, 1, event);
    m.emit(first.playbackSessionId, 2, event);
    const state = m.get(first.playbackSessionId, 1);
    assert.equal(second.generation, 2);
    assert.deepEqual(state.diagnostics.map(x => [x.generation, x.streamId, x.sequence]), [[1, 7, 1], [2, 8, 2]]);
    assert.equal(sent[0][1], 1);
    assert.equal(m.get(first.playbackSessionId, 2), null);
    assert.throws(() => m.begin(first.playbackSessionId, 2));
    m.stop(first.playbackSessionId, 1);
    assert.equal(m.get(first.playbackSessionId, 1).active, true);
    m.stop(first.playbackSessionId, 2);
    assert.equal(m.get(first.playbackSessionId, 1).active, false);
});

test('セッション上限と診断リングの上限を守る', () => {
    const [m] = create();
    const { playbackSessionId: id } = m.begin(undefined, null);
    for (let i = 0; i < 205; i++) m.emit(id, 1, event);
    const state = m.get(id, null);
    assert.equal(state.diagnostics.length, 50);
    assert.equal(state.diagnostics[0].sequence, 156);
    assert.equal(state.diagnostics[49].sequence, 205);
    for (let i = 1; i < 200; i++) m.begin(undefined, null);
    assert.throws(() => m.begin(undefined, null));
});

test('停止後10分で破棄し、再開時は破棄タイマーを取り消す', t => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    const [m] = create();
    const { playbackSessionId: id } = m.begin(undefined, null);
    m.stop(id, 1);
    t.mock.timers.tick(599999);
    assert.ok(m.get(id, null));
    m.begin(id, null);
    t.mock.timers.tick(1);
    assert.ok(m.get(id, null));
    m.stop(id, 2);
    t.mock.timers.tick(600000);
    assert.equal(m.get(id, null), null);
});

test('stderr のパス、URL認証情報、秘密値を伏せ、末尾2048バイトを保持する', () => {
    const text = redactPlaybackDiagnostic('C:\\Users\\foo\\secret.ts /home/foo/secret.ts https://user:pass@example.com/a?token=abc&password=xyz');
    assert.doesNotMatch(text, /Users|home|user:pass|abc|xyz/);
    assert.doesNotMatch(redactPlaybackDiagnostic(String.raw`failed \\server\share\private.ts`), /server|share|private/);
    assert.doesNotMatch(redactPlaybackDiagnostic('failed \"/home/name/My Private/file.ts\" next'), /home|Private|file/);
    assert.doesNotMatch(redactPlaybackDiagnostic('failed /home/name/My Private/file.ts'), /home|Private|file/);
    const tail = appendStderrTail(Buffer.from('a'.repeat(2040)), Buffer.from('b'.repeat(20)));
    assert.equal(tail.length, 2048);
    assert.equal(tail.toString(), 'a'.repeat(2028) + 'b'.repeat(20));
    assert.equal(appendStderrTail(Buffer.from('old'), Buffer.from('x'.repeat(5000))).toString(), 'x'.repeat(2048));
});

test('多数の停止済み世代を整理しても遅延イベントを別の世代へ誤帰属しない', () => {
    const [m] = create();
    const { playbackSessionId: id } = m.begin(undefined, null);
    m.stop(id, 1);
    for (let generation = 2; generation <= 202; generation++) {
        m.begin(id, null);
        m.attachStream(id, generation, generation);
        m.stop(id, generation);
    }
    assert.equal(m.emit(id, 1, event), null);
    assert.equal(m.emit(id, 202, event).streamId, 202);
});

test('2KiB に切られた先頭行を破棄し UTF-8 と途中の秘密情報を露出しない', () => {
    const input = Buffer.from('token=' + '秘'.repeat(800) + '\n' + '正常な診断');
    const tail = appendStderrTail(Buffer.alloc(0), input);
    assert.equal(redactStderrTail(tail), '正常な診断');
    assert.equal(redactStderrTail(Buffer.from('a'.repeat(2048))), '[redacted]');
    assert.equal(redactStderrTail(Buffer.from('token=abc\n正常')), 'token=[redacted]\n正常');
});

test('ライブの上流切替は、その channel を視聴中の世代へ UPSTREAM_UNREACHABLE (likely) として届ける', () => {
    let listener = null;
    const liveSources = { onBackendSwitch: fn => { listener = fn; return () => {}; } };
    const sent = [];
    const m = new PlaybackSessionManageModel({ notifyPlaybackDiagnostic: (e, u) => sent.push([e, u]) }, liveSources);
    const onChannel = m.begin(undefined, 1);
    m.attachChannel(onChannel.playbackSessionId, onChannel.generation, 100);
    const otherChannel = m.begin(undefined, 1);
    m.attachChannel(otherChannel.playbackSessionId, otherChannel.generation, 200);
    const stopped = m.begin(undefined, 1);
    m.attachChannel(stopped.playbackSessionId, stopped.generation, 100);
    m.stop(stopped.playbackSessionId, stopped.generation);

    listener({
        channelId: 100,
        fromBackendId: 'default',
        toBackendId: 'standby',
        reason: 'upstream error: read ECONNRESET token=abc123 /var/lib/x.ts',
        at: Date.now(),
    });

    const onState = m.get(onChannel.playbackSessionId, 1);
    assert.equal(onState.diagnostics.length, 1);
    const [event] = onState.diagnostics;
    assert.equal(event.errorCode, 'UPSTREAM_UNREACHABLE');
    assert.equal(event.certainty, 'likely');
    assert.equal(event.severity, 'info');
    assert.equal(event.backendId, 'standby');
    assert.equal(event.origin, 'upstream');
    assert.equal(event.generation, onChannel.generation);
    assert.equal(event.detail.fromBackendId, 'default');
    assert.equal(event.detail.toBackendId, 'standby');
    assert.ok(!event.detail.reason.includes('abc123'), 'トークンを診断に残さない');
    assert.ok(!event.detail.reason.includes('/var/lib'), 'パスを診断に残さない');
    assert.equal(m.get(otherChannel.playbackSessionId, 1).diagnostics.length, 0);
    assert.equal(m.get(stopped.playbackSessionId, 1).diagnostics.length, 0);
    assert.equal(sent.length, 1);
});

test('上流切替の購読先が無い構成 (liveSources を渡さない) でも生成できる', () => {
    const m = new PlaybackSessionManageModel({ notifyPlaybackDiagnostic() {} });
    const { playbackSessionId, generation } = m.begin(undefined, null);
    m.attachChannel(playbackSessionId, generation, 1);
    assert.equal(m.get(playbackSessionId, null).diagnostics.length, 0);
});

test('障害を伴わない候補変更は上流到達不能の診断を通知しない', () => {
    let listener;
    const sent = [];
    const m = new PlaybackSessionManageModel({ notifyPlaybackDiagnostic: e => sent.push(e) }, {
        onBackendSwitch: fn => { listener = fn; return () => {}; },
    });
    const session = m.begin(undefined, 1);
    m.attachChannel(session.playbackSessionId, session.generation, 100);
    listener({ channelId: 100, fromBackendId: 'standby', toBackendId: 'primary', reason: 'candidate changed', at: Date.now() });
    assert.equal(m.get(session.playbackSessionId, 1).diagnostics.length, 0);
    assert.equal(sent.length, 0);
});
