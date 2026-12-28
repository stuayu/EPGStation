'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
require('reflect-metadata');
const PromiseQueue = require('../../dist/model/PromiseQueue').default;
const CaptionIndexJob = require('../../dist/model/recorded/caption/CaptionIndexJob').default;

test('字幕索引とシーンタイルの解析は共有キューで直列に実行する', async () => {
    const queue = new PromiseQueue();
    const events = [];
    let releaseCaption;
    let signalCaptionStarted;
    const captionStarted = new Promise(resolve => {
        signalCaptionStarted = resolve;
    });
    const captionGate = new Promise(resolve => {
        releaseCaption = resolve;
    });
    const job = new CaptionIndexJob(
        { ffmpeg: 'ffmpeg' },
        {
            findRecordedId: async () => {
                events.push('caption-start');
                signalCaptionStarted();
                await captionGate;
                events.push('caption-end');
                return [];
            },
        },
        {},
        { system: { error: () => {} } },
        task => queue.add(task),
    );

    job.enqueue(12);
    await captionStarted;
    const tilePromise = queue.add(async () => events.push('tile'));
    assert.deepEqual(events, ['caption-start']);
    releaseCaption();
    await tilePromise;
    assert.deepEqual(events, ['caption-start', 'caption-end', 'tile']);
});
