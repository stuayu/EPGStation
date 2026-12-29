'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const AudioTrackUtil = require('../../dist/model/service/stream/util/AudioTrackUtil').default;

const build = (track, isDiskHls) =>
    AudioTrackUtil.replacePlaceholders(
        'ffmpeg -i pipe:0 %AUDIOMAP% out',
        AudioTrackUtil.resolveForDiskHls(track, isDiskHls),
        undefined,
        'ts',
        true,
        2,
        false,
    );

test('disk HLS maps only one audio stream even when both are requested', () => {
    assert.equal(build('all', true), 'ffmpeg -i pipe:0 -map 0:v:0 -map "0:a:0?" out');
});

test('other tracks and non disk HLS are not changed', () => {
    assert.equal(AudioTrackUtil.resolveForDiskHls('sub', true), 'sub');
    assert.equal(AudioTrackUtil.resolveForDiskHls(undefined, true), undefined);
    assert.match(build('all', false), /0:a:1/);
});
