'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const test = require('node:test');
const { hasSubtitleStream } = require('../../dist/model/recorded/analysis/HeavyAnalysisIndexJob');

function makeChild() {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.pid = 456;
    child.killed = false;
    child.kill = () => {
        child.killed = true;
        throw new Error('permission denied');
    };
    return child;
}

test('字幕ストリーム probe は kill が失敗しても child close まで待って直列キューを保持する', async () => {
    const child = makeChild();
    let settled = false;
    const probe = hasSubtitleStream('ffprobe', 'recording.ts', () => child, 2).finally(() => {
        settled = true;
    });
    await new Promise(resolve => setTimeout(resolve, 15));
    assert.equal(child.killed, true);
    assert.equal(settled, false);
    child.emit('error', new Error('kill failed'));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(settled, false);
    child.emit('close', null, 'SIGKILL');
    await assert.rejects(probe, /SubtitleProbeTimeout/);
    assert.equal(settled, true);
});
