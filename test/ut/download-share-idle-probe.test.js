'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const { isDownloadShareIdle } = require('../../dist/model/downloadShare/DownloadShareIdleProbe');

const sources = (over = {}) => ({
    getStreamCount: () => 0,
    getDlnaActivity: () => ({ live: 0, recorded: 0 }),
    findSessions: async () => [],
    ...over,
});

test('視聴 (DLNA を含む) と録画が無いときだけ idle', async () => {
    assert.equal(await isDownloadShareIdle(sources()), true);
    assert.equal(await isDownloadShareIdle(sources({ getStreamCount: () => 1 })), false);
    assert.equal(await isDownloadShareIdle(sources({ getDlnaActivity: () => ({ live: 1, recorded: 0 }) })), false);
    assert.equal(await isDownloadShareIdle(sources({ getDlnaActivity: () => ({ live: 0, recorded: 1 }) })), false);
    assert.equal(await isDownloadShareIdle(sources({ findSessions: async () => [{}] })), false);
});

test('確認中に DLNA 視聴が始まれば busy、録画状態を読めなければ unknown', async () => {
    let calls = 0;
    const getDlnaActivity = () => ({ live: 0, recorded: calls++ === 0 ? 0 : 1 });
    assert.equal(await isDownloadShareIdle(sources({ getDlnaActivity })), false);
    const findSessions = async () => {
        throw new Error('DB offline');
    };
    await assert.rejects(isDownloadShareIdle(sources({ findSessions })), /DownloadShareLoadUnknown/);
});
