'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const Router = require('../../dist/model/backend/BackendRouter').default;

// useForRecording の既定は default だけ true (BackendRegistry と同じ)
const entry = (id, policy = {}) => ({
    provider: { id },
    policy: {
        id,
        priority: 10,
        enabled: true,
        useForLive: true,
        useForRecording: id === 'default',
        channels: null,
        maxConcurrent: null,
        isDefault: id === 'default',
        ...policy,
    },
});

// 登録内容と、id で引く provider (BackendRegistry.get と同じ役割)
const registry = entries => ({
    getEntries: () => entries,
    get: id => entries.find(entry => entry.provider.id === id)?.provider,
});

const monitor = (blocked = []) => ({
    ensureStarted() {},
    canAttempt: id => !blocked.includes(id),
    getActiveUpstreams: () => 0,
});

test('追加バックエンドが無い構成では録画の候補は既定の 1 件だけ (従来どおり)', () => {
    const router = new Router(registry([entry('default', { priority: 0 })]), monitor());
    assert.equal(router.hasAdditionalBackends(), false);
    assert.deepEqual(router.selectForStream(1, 'record').map(p => p.id), ['default']);
});

test('useForRecording な追加バックエンドを既定の後ろに priority 順で並べる', () => {
    const entries = [
        entry('default', { priority: 0 }),
        entry('late', { priority: 5, useForRecording: true }),
        entry('early', { priority: -1, useForRecording: true }),
    ];
    const router = new Router(registry(entries), monitor());
    assert.deepEqual(router.selectForStream(1, 'record').map(p => p.id), ['default', 'early', 'late']);
});

test('既定は useForRecording に関係なく先頭に置く', () => {
    const entries = [entry('default', { priority: 99, useForRecording: false }), entry('other', { priority: -5, useForRecording: true })];
    const router = new Router(registry(entries), monitor());
    assert.deepEqual(router.selectForStream(1, 'record').map(p => p.id), ['default', 'other']);
});

test('useForRecording が false・無効・channels 対象外の追加バックエンドは録画候補にしない', () => {
    const entries = [
        entry('default', { priority: 0 }),
        entry('off', { useForRecording: false }),
        entry('disabled', { useForRecording: true, enabled: false }),
        entry('other-channel', { useForRecording: true, channels: [2] }),
        entry('match', { useForRecording: true, channels: [1, 3] }),
    ];
    const router = new Router(registry(entries), monitor());
    assert.deepEqual(router.selectForStream(1, 'record').map(p => p.id), ['default', 'match']);
});

test('遮断中の追加バックエンドは録画候補から外す (既定は遮断器を見ない)', () => {
    const entries = [entry('default', { priority: 0 }), entry('standby', { useForRecording: true })];
    const router = new Router(registry(entries), monitor(['standby', 'default']));
    assert.deepEqual(router.selectForStream(1, 'record').map(p => p.id), ['default']);
});

test('data-broadcasting は録画の設定に関係なく既定の 1 件だけ', () => {
    const entries = [entry('default', { priority: 0 }), entry('standby', { useForRecording: true, useForLive: true })];
    const router = new Router(registry(entries), monitor());
    assert.deepEqual(router.selectForStream(1, 'data-broadcasting').map(p => p.id), ['default']);
});

test('録画の候補を選ぶと Operator 側の健全性監視を開始する', () => {
    let started = 0;
    const entries = [entry('default', { priority: 0 }), entry('standby', { useForRecording: true })];
    const router = new Router(registry(entries), { ...monitor(), ensureStarted: () => started++ });
    router.selectForStream(1, 'record');
    assert.equal(started, 1);
});
