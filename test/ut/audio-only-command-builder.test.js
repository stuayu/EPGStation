'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildAudioOnlyCommand } = require('../../dist/model/stream/builder/AudioOnlyCommandBuilder');

test('ライブ主音声は ADTS コピーで出力する', () => {
    assert.equal(buildAudioOnlyCommand({ input: 'live' }), '%FFMPEG% -dual_mono_mode main -i pipe:0 -vn -sn -dn -map "0:a:0?" -c:a copy -f adts pipe:1');
});
for (const bitrate of [64, 96, 128, 192]) {
    test(`${bitrate}k 指定は AAC を再エンコードする`, () => {
        assert.equal(buildAudioOnlyCommand({ input: 'live', bitrate }), `%FFMPEG% -dual_mono_mode main -i pipe:0 -vn -sn -dn -map "0:a:0?" -c:a aac -b:a ${bitrate}k -f adts pipe:1`);
    });
}
test('TS のデュアルモノ副音声は再エンコードする', () => {
    assert.equal(buildAudioOnlyCommand({ input: 'ts', audioTrack: 'sub' }), '%FFMPEG% -dual_mono_mode sub -i pipe:0 -vn -sn -dn -map "0:a:0?" -c:a aac -b:a 128k -f adts pipe:1');
});
test('複数 ES の副音声も 1 本だけ出力する', () => {
    assert.equal(buildAudioOnlyCommand({ input: 'live', audioTrack: 'sub', audioStreamCount: 2 }), '%FFMPEG% -dual_mono_mode main -i pipe:0 -vn -sn -dn -map "0:a:1?" -c:a copy -f adts pipe:1');
});
test('録画 encoded の副音声は seek と pan を適用する', () => {
    assert.equal(buildAudioOnlyCommand({ input: 'encoded', audioTrack: 'sub', bitrate: 128 }), '%FFMPEG% -dual_mono_mode main -ss %SS% -i %INPUT% -vn -sn -dn -map "0:a:0?" -c:a aac -b:a 128k -af "pan=stereo|c0=c1|c1=c1" -f adts pipe:1');
});
test('音声ブーストも再エンコードする', () => {
    assert.equal(buildAudioOnlyCommand({ input: 'live', audioBoost: 2 }), '%FFMPEG% -dual_mono_mode main -i pipe:0 -vn -sn -dn -map "0:a:0?" -c:a aac -b:a 128k -af volume=2 -f adts pipe:1');
});
