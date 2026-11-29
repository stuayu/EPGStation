'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');

const CLIENT_SRC = path.resolve(__dirname, '../../client/src');

/**
 * クライアントの TypeScript を CJS に変換して読み込む。
 * 相対 import は読み込み元から、`@/` は client/src から解決する。外部パッケージは通常の require。
 * @param {string} file 絶対パス
 * @param {Map<string, object>} cache 読み込み済みモジュール
 */
function loadTs(file, cache = new Map()) {
    const abs = path.resolve(file);
    if (cache.has(abs)) return cache.get(abs).exports;
    const source = fs.readFileSync(abs, 'utf8');
    const { outputText } = ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, experimentalDecorators: true },
    });
    const module = { exports: {} };
    cache.set(abs, module);
    const dir = path.dirname(abs);
    const resolveName = name => {
        const base = name.startsWith('@/') ? path.join(CLIENT_SRC, name.slice(2)) : path.resolve(dir, name);
        return base.endsWith('.ts') || base.endsWith('.vue') ? base : `${base}.ts`;
    };
    const req = name => (name.startsWith('.') || name.startsWith('@/') ? loadTs(resolveName(name), cache) : require(name));
    new Function('require', 'module', 'exports', outputText)(req, module, module.exports);
    return module.exports;
}

const UTIL = path.join(CLIENT_SRC, 'util');
const SESSION_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SAMPLE_ID = '11111111-2222-4333-8444-555555555555';

test('再生セッション ID は UUID v4 の形で、サーバの受理条件と一致する', () => {
    const { createPlaybackSessionId, isPlaybackSessionId } = loadTs(path.join(UTIL, 'PlaybackSessionIdUtil.ts'));
    assert.equal(isPlaybackSessionId(SAMPLE_ID), true);
    assert.equal(isPlaybackSessionId('11111111-2222-1333-8444-555555555555'), false, 'version 1 は不可');
    assert.equal(isPlaybackSessionId('not-a-uuid'), false);
    assert.equal(isPlaybackSessionId(null), false);

    // randomUUID があればそれを使い、小文字に揃える
    assert.equal(createPlaybackSessionId({ randomUUID: () => 'ABCDEF01-2345-4678-9abc-def012345678' }), 'abcdef01-2345-4678-9abc-def012345678');
    // randomUUID が無い (LAN の http) ときは getRandomValues から v4 を組む
    const filled = createPlaybackSessionId({ getRandomValues: bytes => bytes.fill(0xff) });
    assert.match(filled, SESSION_RE);
    assert.equal(filled, 'ffffffff-ffff-4fff-bfff-ffffffffffff');
    // 乱数源が一つも無くても形は崩れない
    assert.match(createPlaybackSessionId({}), SESSION_RE);
    // randomUUID が壊れた値を返したら組み直す
    assert.match(createPlaybackSessionId({ randomUUID: () => 'broken', getRandomValues: bytes => bytes.fill(0) }), SESSION_RE);
});

test('配信 URL への付与は既存のクエリを壊さず、不正な ID は付けない', () => {
    const { appendPlaybackSessionId } = loadTs(path.join(UTIL, 'PlaybackSessionIdUtil.ts'));
    assert.equal(appendPlaybackSessionId('/api/streams/live/1/original', SAMPLE_ID), `/api/streams/live/1/original?playbackSessionId=${SAMPLE_ID}`);
    assert.equal(
        appendPlaybackSessionId('http://h/api/streams/live/1/m2tsll?mode=3&audioTrack=all', SAMPLE_ID),
        `http://h/api/streams/live/1/m2tsll?mode=3&audioTrack=all&playbackSessionId=${SAMPLE_ID}`,
    );
    assert.equal(appendPlaybackSessionId('/x?mode=1', null), '/x?mode=1');
    assert.equal(appendPlaybackSessionId('/x?mode=1', 'bad'), '/x?mode=1');
});

test('視聴画面の ID は画質切替をまたいで同じで、対象が変わったときだけ取り替える', () => {
    const registry = loadTs(path.join(UTIL, 'PlaybackSessionRegistry.ts'));
    registry.releasePlaybackSessionId();
    assert.equal(registry.currentPlaybackSessionId(), null, '視聴画面が無いときは付けない');

    const first = registry.acquirePlaybackSessionId({ randomUUID: () => SAMPLE_ID });
    assert.equal(first, SAMPLE_ID);
    assert.equal(registry.acquirePlaybackSessionId({ randomUUID: () => 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }), SAMPLE_ID, '同じ論理視聴では同じ ID');

    const renewed = registry.renewPlaybackSessionId({ randomUUID: () => 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' });
    assert.equal(renewed, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');

    // 別の視聴画面のものは解放しない
    registry.releasePlaybackSessionId('cccccccc-cccc-4ccc-8ccc-cccccccccccc');
    assert.equal(registry.currentPlaybackSessionId(), renewed);
    registry.releasePlaybackSessionId(renewed);
    assert.equal(registry.currentPlaybackSessionId(), null);
});

test('ネイティブの配信 URL は session が付いたときだけ playbackSessionId を付ける', () => {
    const { decideNativeSource } = loadTs(path.join(CLIENT_SRC, 'platform/nativePlayerSourceUtils.ts'));
    const base = { os: 'android', hasMpeg2Hw: false, channelId: 12, mode: 4, noDecoderSeen: false };
    assert.deepEqual(decideNativeSource(base), { kind: 'ts', container: 'm2tsll', path: '/api/streams/live/12/m2tsll?mode=4' });
    assert.deepEqual(decideNativeSource({ ...base, playbackSessionId: SAMPLE_ID }), {
        kind: 'ts',
        container: 'm2tsll',
        path: `/api/streams/live/12/m2tsll?mode=4&playbackSessionId=${SAMPLE_ID}`,
    });
    assert.deepEqual(decideNativeSource({ ...base, hasMpeg2Hw: true, playbackSessionId: SAMPLE_ID }), {
        kind: 'ts',
        container: 'original',
        path: `/api/streams/live/12/original?playbackSessionId=${SAMPLE_ID}`,
    });
    assert.deepEqual(decideNativeSource({ ...base, playbackSessionId: 'not-valid' }), { kind: 'ts', container: 'm2tsll', path: '/api/streams/live/12/m2tsll?mode=4' });
});

test('古い世代と重複を捨て、同じ警告は一件にまとめて解消通知で消す', () => {
    const u = loadTs(path.join(UTIL, 'PlaybackDiagnosticStateUtil.ts'));
    const event = (sequence, generation, extra = {}) => ({ playbackSessionId: SAMPLE_ID, generation, sequence, timestamp: sequence * 1000, streamId: 1, backendId: 'default', origin: 'source', severity: 'error', certainty: 'confirmed', errorCode: 'SOURCE_NO_DATA', message: '受信なし', recoverable: true, retryable: true, resolved: false, ...extra });
    let state = u.createPlaybackDiagnosticState(SAMPLE_ID);
    state = u.acceptPlaybackDiagnostic(state, event(1, 2)).state;
    assert.equal(u.acceptPlaybackDiagnostic(state, event(2, 1)).result, 'stale');
    assert.equal(u.acceptPlaybackDiagnostic(state, event(1, 2)).result, 'duplicate');
    state = u.acceptPlaybackDiagnostic(state, event(3, 2)).state;
    assert.equal(u.deriveActivePlaybackIssues(state).length, 1);
    state = u.acceptPlaybackDiagnostic(state, event(4, 2, { severity: 'info', resolved: true })).state;
    assert.equal(u.deriveActivePlaybackIssues(state).length, 0);
});

test('warning だけでは 8 秒未満に表示せず、error は即表示する', () => {
    const u = loadTs(path.join(UTIL, 'PlaybackDiagnosticStateUtil.ts'));
    const event = { playbackSessionId: SAMPLE_ID, generation: 1, sequence: 1, timestamp: 1000, streamId: 1, backendId: 'default', origin: 'source', severity: 'warning', certainty: 'likely', errorCode: 'SOURCE_STALLED', message: '待機中', recoverable: true, retryable: true, resolved: false };
    let state = u.acceptPlaybackDiagnostic(u.createPlaybackDiagnosticState(SAMPLE_ID), event).state;
    assert.equal(u.derivePlaybackStatusView(state, { waitingSince: 1000, now: 8999 }), null);
    assert.notEqual(u.derivePlaybackStatusView(state, { waitingSince: 1000, now: 9000 }), null);
    state = u.acceptPlaybackDiagnostic(state, { ...event, sequence: 2, severity: 'error' }).state;
    assert.equal(u.derivePlaybackStatusView(state, { waitingSince: null, now: 1000 }).kind, 'issue');
});

test('統計は取得不能値を不明にし、値と単位を整形する', () => {
    const u = loadTs(path.join(UTIL, 'PlaybackStatsUtil.ts'));
    assert.equal(u.formatResolutionStat(null, 1080), '不明');
    assert.equal(u.formatBitrateStat(8500), '8.50 Mbps');
    assert.equal(u.formatSecondsStat(NaN), '不明');
    assert.equal(u.formatFrameStat(100, 5), '100 枚 / ドロップ 5 枚 (5.00%)');
});

test('診断コピーは任意の詳細値に含まれる秘密情報を出力しない', () => {
    const u = loadTs(path.join(UTIL, 'PlaybackDiagnosticCopyUtil.ts'));
    const event = { playbackSessionId: SAMPLE_ID, generation: 1, sequence: 1, timestamp: 1000, streamId: 1, backendId: 'default', origin: 'encoder', severity: 'error', certainty: 'confirmed', errorCode: 'ENCODER_EXIT', message: '失敗', recoverable: false, retryable: true, resolved: false, detail: { exitCode: 1, password: 'secret-password', authorization: 'Bearer-secret', cookie: 'secret-cookie' } };
    const text = u.formatPlaybackDiagnosticLine(event);
    assert.match(text, /exitCode=1/);
    assert.doesNotMatch(text, /secret-password|Bearer-secret|secret-cookie/);
});

test('固まりと復旧の申告は 10 秒間隔を守り、待機中は最新値を送る', () => {
    const { createClientHealthReporter } = loadTs(path.join(UTIL, 'PlaybackClientHealthUtil.ts'));
    const reporter = createClientHealthReporter();
    reporter.request({ stalled: true });
    assert.deepEqual(reporter.flush(1000), { stalled: true });
    reporter.request({ stalled: true });
    reporter.request({ recovered: true });
    assert.equal(reporter.flush(10999), null);
    assert.deepEqual(reporter.flush(11000), { recovered: true });
    assert.equal(reporter.hasPending(), false);
});
