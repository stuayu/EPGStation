'use strict';

require('reflect-metadata');

const assert = require('node:assert/strict');
const test = require('node:test');
const route = require('../../dist/model/service/api/videos/{videoFileId}/offline.js');

test('オフライン保存ルートは HEVC fMP4 用 format クエリを公開する', () => {
    assert.deepEqual(
        route.get.apiDoc.parameters.map(parameter => parameter.$ref),
        [
            '#/components/parameters/PathVideoFileId',
            '#/components/parameters/PlaybackProfile',
            '#/components/parameters/OfflineVideoFormat',
            '#/components/parameters/StreamAudioTrack',
        ],
    );
});

test('HTTP 切断を待機中の保存モデルへ渡し、切断済みの応答には書き込まない', async () => {
    const { EventEmitter } = require('node:events');
    const container = require('../../dist/model/ModelContainer').default;
    const req = Object.assign(new EventEmitter(), { params: { videoFileId: '7' }, query: { profile: 'profile' } });
    const res = Object.assign(new EventEmitter(), { headersSent: false });
    let signal;
    container.bind('IOfflineVideoApiModel').toConstantValue({
        startOfflineStream: (_id, _profile, _audio, _format, abortSignal) => {
            signal = abortSignal;
            return new Promise((resolve, reject) => {
                abortSignal.addEventListener('abort', () => reject(abortSignal.reason), { once: true });
            });
        },
    });
    try {
        const pending = route.get(req, res);
        assert.equal(signal.aborted, false);
        res.emit('close');
        await pending;
        assert.equal(signal.aborted, true);
        assert.equal(req.listenerCount('aborted'), 0);
        assert.equal(res.listenerCount('close'), 0);
    } finally {
        container.unbind('IOfflineVideoApiModel');
    }
});
