'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { patchMpegtsDist } = require('../../client/mpegtsAdtsPatch.js');

const source = fs.readFileSync(path.resolve(__dirname, '../../client/node_modules/mpegts.js/dist/mpegts.js'), 'utf8');

const between = (text, start, end) => {
    const from = text.indexOf(start);
    const to = text.indexOf(end, from);
    assert.ok(from >= 0 && to > from, start);
    return text.slice(from, to);
};

/** 配布物へ置換を当てた後の MSEController から、初期化セグメントに関わる処理だけを取り出す */
function makeController({ streaming }) {
    const patched = patchMpegtsDist(source);
    const body =
        between(patched, 'e.prototype.appendInitSegment=function', ',e.prototype.appendMediaSegment=') +
        ';' +
        between(patched, 'e.prototype._onSourceOpen=function', ',e.prototype._onEndStreaming=') +
        ';';
    const log = { v() {}, e() {}, w() {} };
    const Controller = new Function('r', 's', 'o', `function e(){}${body}return e;`)(
        { a: log },
        { a: {} },
        { a: { safari: true } },
    );
    const created = [];
    const controller = new Controller();
    Object.assign(controller, {
        TAG: 'test',
        e: {},
        _config: {},
        _emitter: { emit() {} },
        _mediaSource: {
            readyState: 'open',
            streaming,
            removeEventListener() {},
            addSourceBuffer(mime) {
                created.push(mime);
                return { addEventListener() {}, updating: false };
            },
        },
        _pendingSourceBufferInit: [],
        _pendingSegments: { video: [], audio: [] },
        _lastInitSegments: {},
        _mimeTypes: { video: null, audio: null },
        _sourceBuffers: { video: null, audio: null },
        _hasPendingSegments: () => true,
        _doAppendSegments() {},
    });
    return { controller, created };
}

const init = { type: 'video', container: 'video/mp4', codec: 'avc1.64001f' };

test('startstreaming より先に届いた初期化セグメントから SourceBuffer を作る', () => {
    const { controller, created } = makeController({ streaming: false });
    controller.appendInitSegment({ ...init });
    assert.equal(created.length, 0);
    controller._mediaSource.streaming = true;
    controller._onStartStreaming();
    assert.equal(created.length, 1);
    assert.equal(controller._pendingSourceBufferInit.length, 0);
    assert.equal(controller._pendingSegments.video.length, 1);
});

test('streaming=false のまま sourceopen になっても積み直しを繰り返さない', () => {
    const { controller, created } = makeController({ streaming: false });
    controller.appendInitSegment({ ...init });
    controller._onSourceOpen();
    assert.equal(controller._pendingSourceBufferInit.length, 1);
    assert.equal(controller._pendingSegments.video.length, 1);
    assert.equal(created.length, 0);
});
