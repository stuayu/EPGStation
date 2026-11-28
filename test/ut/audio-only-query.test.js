'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { parseAudioOnlyQuery } = require('../../dist/model/service/api');

function createResponse() {
    const res = {
        statusCode: undefined,
        body: undefined,
        status(code) {
            res.statusCode = code;
            return res;
        },
        json(value) {
            res.body = value;
            return res;
        },
    };
    return res;
}

test('audioTrack と bitrate の正しい値を通す', () => {
    const res = createResponse();
    assert.deepEqual(parseAudioOnlyQuery({ query: { audioTrack: 'sub', bitrate: '128' } }, res), {
        audioTrack: 'sub',
        bitrate: 128,
    });
    assert.deepEqual(parseAudioOnlyQuery({ query: { audioTrack: 1, bitrate: 64 } }, res), {
        audioTrack: '1',
        bitrate: 64,
    });
    assert.deepEqual(parseAudioOnlyQuery({ query: {} }, res), { audioTrack: undefined, bitrate: undefined });
    assert.equal(res.statusCode, undefined);
});

test('不正な audioTrack / bitrate は 400 にして null を返す', () => {
    for (const query of [{ audioTrack: 'all' }, { audioTrack: '' }, { bitrate: '100' }, { bitrate: '' }]) {
        const res = createResponse();
        assert.equal(parseAudioOnlyQuery({ query }, res), null);
        assert.equal(res.statusCode, 400);
        assert.deepEqual(res.body, { code: 400, message: 'Invalid audioTrack or bitrate' });
    }
});
