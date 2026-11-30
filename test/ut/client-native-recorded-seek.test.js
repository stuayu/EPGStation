'use strict';

/**
 * 録画のネイティブ再生のシーク経路を、ソースの構造で確かめる。
 * 変換 HLS (iOS / Android 共通) は時計が開始位置からの相対値なので、範囲外への移動は配信を作り直す。
 * 元ファイル (Android の直接再生) は時計が絶対位置なので、プレイヤーの seek を絶対位置で呼ぶ。
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const nativeVideo = fs.readFileSync(path.resolve(__dirname, '../../client/src/components/video/NativeVideo.vue'), 'utf8');

/** メソッド本体 (次のメソッド宣言までの範囲) を取り出す。見つからなければ例外 */
const methodBody = (source, name) => {
    const start = source.search(new RegExp(`(public|private) (async )?${name}\\(`));
    assert.notEqual(start, -1, `${name} が見つからない`);
    const rest = source.slice(start + 1);
    const next = rest.search(/\n    (public|private|\/\*\*|@Watch)[^\n]*\n/);
    return rest.slice(0, next === -1 ? rest.length : next);
};

test('録画の変換 HLS では OS によらず範囲外へのシークを配信の作り直しにする (Android の絶対位置シークの回帰防止)', () => {
    const body = methodBody(nativeVideo, 'seekRecorded');
    assert.match(body, /getNativeOs\(\) === 'ios' \|\| this\.recordedSourceKind === 'hls'/);
    assert.match(body, /await this\.reloadRecordedHls\(target\)/);
    assert.match(body, /await seekNativePlayer\(target\)/);
});

test('時計の開始位置オフセットは OS で分けず、ライブだけ 0 にする', () => {
    const body = methodBody(nativeVideo, 'getHlsOffset');
    assert.match(body, /return this\.isLive \? 0 : this\.hlsOffset;/);
    assert.doesNotMatch(body, /getNativeOs/);
});

test('録画 HLS の開始位置は整数秒へ切り捨ててから時計・API へ渡す (サーバの ss と時計の基準をそろえる)', () => {
    const body = methodBody(nativeVideo, 'startRecordedHls');
    assert.match(body, /Math\.floor\(/);
    assert.match(body, /this\.hlsOffset = start;/);
    assert.match(body, /this\.clockPosition = start;/);
    assert.match(body, /startRecordedHLS\(this\.videoFileId, start,/);
    assert.match(body, /this\.recordedSourceKind = 'hls';/);
});

test('元ファイルの読み込みでは前の HLS の開始位置を持ち越さない', () => {
    const start = nativeVideo.indexOf("if (recordedDecision.kind === 'recorded-file')");
    assert.notEqual(start, -1);
    const block = nativeVideo.slice(start, start + 400);
    assert.match(block, /this\.recordedSourceKind = 'file';/);
    assert.match(block, /this\.hlsOffset = 0;/);
    assert.ok(block.indexOf('this.hlsOffset = 0;') < block.indexOf('await loadNativePlayer'));
});
