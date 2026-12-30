'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const container = require('../../dist/model/ModelContainer').default;
const { beginPlaybackSession } = require('../../dist/model/api/stream/PlaybackSessionRequest');
const get = require('../../dist/model/service/api/playback/sessions/{playbackSessionId}').get;
const post = require('../../dist/model/service/api/playback/sessions/{playbackSessionId}/client-health').post;
const uuid = '12f3bbce-a393-42c0-a123-777777777777';
function response() {
    return { headers: {}, setHeader(k,v) { this.headers[k]=v; }, header(k,v) { this.headers[k]=v; return this; }, status(n) { this.statusCode=n; return this; }, json(v) { this.body=v; return this; } };
}
test('配信開始は UUID を検証し採番結果をヘッダに返す', async () => {
    const old = container.get;
    const calls = [];
    container.get = key => key === 'IAuthModel' ? { isEnabled: () => false } : { begin: (...args) => { calls.push(args); return { playbackSessionId: uuid, generation: 2 }; } };
    try {
        let res = response();
        assert.equal(await beginPlaybackSession({ query: { playbackSessionId: 'wrong' } }, res), null);
        assert.equal(res.statusCode, 400);
        res = response();
        assert.equal((await beginPlaybackSession({ query: {} }, res)).generation, 2);
        assert.equal(res.headers['X-Playback-Session-Id'], uuid);
        assert.deepEqual(calls, [[undefined, null]]);
    } finally { container.get = old; }
});
test('セッション照会と client-health は所有者とサイズと世代を検証', async () => {
    const old = container.get;
    const events = [];
    const model = { get: id => id === uuid ? { generation: 2 } : null, emit: (...args) => { events.push(args); return { origin: 'client' }; } };
    container.get = key => key === 'IAuthModel' ? { isEnabled: () => false } : model;
    const req = { headers: {}, params: { playbackSessionId: uuid }, body: { generation: 2, detail: { droppedFrames: 3 } } };
    try {
        let res = response(); await get(req, res); assert.equal(res.statusCode, 200);
        res = response(); await post(req, res); assert.equal(res.statusCode, 200); assert.equal(events[0][2].origin, 'client');
        res = response(); await post({ ...req, body: { generation: 2, detail: { text: 'x' } } }, res); assert.equal(res.statusCode, 400);
        res = response(); await post({ ...req, body: { generation: 2, detail: { x: 'x'.repeat(3000) } } }, res); assert.equal(res.statusCode, 413);
        res = response(); await get({ ...req, params: { playbackSessionId: 'other' } }, res); assert.equal(res.statusCode, 404);
    } finally { container.get = old; }
});
test('media token のユーザーを所有者とし、認証有効時の匿名 ID 再利用を拒否', async () => {
    const old = container.get;
    const calls = [];
    const auth = { isEnabled: () => true, verify: async () => null, verifyMediaToken: async token => token === 'valid' ? { uid: 42 } : null };
    container.get = key => key === 'IAuthModel' ? auth : { begin: (...args) => { calls.push(args); return { playbackSessionId: uuid, generation: 1 }; } };
    try {
        let res = response();
        await beginPlaybackSession({ headers: {}, query: { token: 'valid', playbackSessionId: uuid } }, res);
        assert.deepEqual(calls, [[uuid, 42]]);
        res = response();
        assert.equal(await beginPlaybackSession({ headers: {}, query: { playbackSessionId: uuid } }, res), null);
        assert.equal(res.statusCode, 404);
    } finally { container.get = old; }
});
test('HLS は開始応答の本文とヘッダに同一 ID を返す', async () => {
    const route = require('../../dist/model/service/api/streams/live/{channelId}/hls').get;
    const old = container.get;
    let option;
    container.get = key => key === 'IAuthModel' ? { isEnabled: () => false } : key === 'IPlaybackSessionManageModel' ? { begin: () => ({ playbackSessionId: uuid, generation: 1 }) } : { startLiveHLSStream: async value => { option = value; return { streamId: 7, liveTimeshiftEnabled: true }; } };
    try {
        const res = response();
        await route({ headers: {}, params: { channelId: '4' }, query: { mode: 0, disableLiveTimeshift: 'true' } }, res);
        assert.equal(res.headers['X-Playback-Session-Id'], uuid);
        assert.deepEqual(res.body, { streamId: 7, liveTimeshiftEnabled: true, playbackSessionId: uuid });
        assert.equal(option.disableLiveTimeshift, true);
        assert.deepEqual(option.playbackSession, { playbackSessionId: uuid, generation: 1 });
    } finally { container.get = old; }
});
