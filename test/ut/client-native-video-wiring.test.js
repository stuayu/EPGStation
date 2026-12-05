'use strict';

/**
 * NativeVideo の配線を、ソースの構造で確かめる。Vue を Node で描画できないため、
 * 「どの関数がどの関数を呼ぶか」「タイマーをどこが持つか」「禁止した経路が戻っていないか」を検査する。
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const read = relativePath => fs.readFileSync(path.resolve(__dirname, '../../client/src/components/video', relativePath), 'utf8');
const nativeVideo = read('NativeVideo.vue');
const controls = read('native/NativeVideoControls.vue');
const seekBar = read('native/NativeSeekBar.vue');

/** メソッド本体 (次のメソッド宣言までの範囲) を取り出す。見つからなければ例外 */
const methodBody = (source, name) => {
    const start = source.search(new RegExp(`(public|private) (async )?${name}\\(`));
    assert.notEqual(start, -1, `${name} が見つからない`);
    const rest = source.slice(start + 1);
    const next = rest.search(/\n    (public|private|\/\*\*|@Watch)[^\n]*\n/);
    return rest.slice(0, next === -1 ? rest.length : next);
};

test('NativeVideo は BaseVideo / DPlayer を取り込まない (隠し DPlayer・継承の禁止)', () => {
    assert.doesNotMatch(nativeVideo, /import[^;]*BaseVideo/);
    assert.doesNotMatch(nativeVideo, /extends\s+BaseVideo/);
    assert.doesNotMatch(nativeVideo, /from\s+['"][^'"]*DPlayer/);
    assert.doesNotMatch(nativeVideo, /new DPlayer/);
});

test('自動再生は読み直しの意図 (変数) で決め、autoplay: true を直書きしない', () => {
    assert.doesNotMatch(nativeVideo, /autoplay:\s*true/);
    assert.match(nativeVideo, /loadNativePlayer\(\{ path: recordedDecision\.path, positionSec: this\.pendingPosition, autoplay \}\)/);
    assert.match(nativeVideo, /loadNativePlayer\(\{ path: decision\.path, autoplay \}\)/);
});

test('NativeVideo は mode を自分で書き換えない (画質の切替は親が mode を変える)', () => {
    assert.doesNotMatch(nativeVideo, /this\.mode\s*=[^=]/);
    assert.doesNotMatch(nativeVideo, /this\.hlsMode\s*=[^=]/);
});

test('mode / hlsMode の変更は queueSourceReload を経て reloadSource で読み直す', () => {
    assert.match(nativeVideo, /@Watch\('mode'\)[\s\S]*?public onSourceChange\(\): void \{\s*this\.queueSourceReload\(\);/);
    assert.match(nativeVideo, /@Watch\('hlsMode'\)[\s\S]*?public onHlsModeChange\(\): void \{\s*this\.queueSourceReload\(\);/);
    assert.match(methodBody(nativeVideo, 'queueSourceReload'), /void this\.reloadSource\(\)/);
});

test('読み直しは 1 tick に 1 回へまとめる (同時に変わっても二重に配信を開始しない)', () => {
    const body = methodBody(nativeVideo, 'queueSourceReload');
    assert.match(body, /if \(this\.sourceReloadQueued === true\) return;/);
    assert.match(body, /this\.\$nextTick/);
});

test('画質の切替は今の再生位置から読み直す (pendingPosition は seek でしか変わらないため合わせる)', () => {
    const body = methodBody(nativeVideo, 'queueSourceReload');
    assert.match(body, /this\.pendingPosition = resolveRetryPosition\(this\.seekingRecorded, this\.pendingPosition, this\.getPlaybackClock\(\)\)/);
    assert.match(body, /this\.pendingPosition = resolveRetryPosition[\s\S]*void this\.reloadSource\(\)/);
});

test('録画の元ファイル再生中に画質が変わったら変換 HLS へ回す', () => {
    const body = methodBody(nativeVideo, 'queueSourceReload');
    assert.match(body, /this\.currentContainer === 'original'\) this\.preferRecordedHls = true/);
    assert.match(nativeVideo, /noDecoderSeen: this\.noDecoderSeen \|\| this\.preferRecordedHls/);
});

test('読み直しの再生意図は利用者の wantsPlayback から決める', () => {
    const body = methodBody(nativeVideo, 'reloadSource');
    assert.match(body, /resolveNativeAutoplay\(\{ initial: false, wantsPlayback: this\.wantsPlayback, reason: 'quality-switch' \}\)/);
    assert.match(body, /this\.wantsPlayback = autoplay;/);
    assert.match(body, /finally \{[\s\S]*?this\.reloadingGeneration = null/);
});

test('再読み込みボタンは retryPlayback (連打ガード付き) を呼ぶ', () => {
    assert.match(nativeVideo, /@reload="retryPlayback"/);
    assert.match(methodBody(nativeVideo, 'retryPlayback'), /shouldAcceptRetry\(this\.reloadingGeneration !== null\)/);
    assert.match(nativeVideo, /get isReloading\(\): boolean \{\s*return this\.reloadingGeneration !== null;/);
});

test('画質メニューの変更は親へ透過して emit するだけ', () => {
    assert.match(nativeVideo, /@quality-change="\$emit\('qualityChange', \$event\)"/);
    assert.match(nativeVideo, /@Prop\(\{ default: \(\) => \[\] \}\)\s*public qualityOptions!/);
    assert.match(nativeVideo, /@Prop\(\{ default: null \}\)\s*public currentQualityMode!/);
});

test('表示状態の変化だけ controlsVisibleChange(visible) を出す', () => {
    assert.match(methodBody(nativeVideo, 'setControlsVisible'), /if \(this\.controlsVisible === visible\) return;[\s\S]*?\$emit\('controlsVisibleChange', visible\)/);
});

test('タイマーを持つのは NativeVideo だけ (操作バー・シークバーは持たない)', () => {
    for (const source of [controls, seekBar]) {
        assert.doesNotMatch(source, /setTimeout|setInterval/);
    }
    // NativeVideo の 3000ms 自動非表示は 1 箇所だけで張る
    assert.equal((nativeVideo.match(/window\.setTimeout\(this\.onHideTimer/g) || []).length, 1);
    assert.match(nativeVideo, /NATIVE_CONTROLS_AUTO_HIDE_MS/);
});

test('beforeUnmount で自動非表示のタイマーを解除する', () => {
    assert.match(methodBody(nativeVideo, 'beforeUnmount'), /this\.clearHideTimer\(\)/);
});

test('ポインタ・タッチの操作で再表示する (mouse だけに依存しない)', () => {
    assert.match(nativeVideo, /@pointerdown="onPointerActivity"/);
    assert.match(nativeVideo, /@touchstart\.passive="onPointerActivity"/);
});

test('操作バーの interaction-start / end は親の自動非表示へ届く', () => {
    assert.match(nativeVideo, /@interaction-start="onInteractionStart"/);
    assert.match(nativeVideo, /@interaction-end="onInteractionEnd"/);
});

test('公開メソッドは W2-B の契約どおり揃っている', () => {
    for (const name of ['togglePlay', 'seekBy', 'seekTo', 'getPosition', 'getDuration', 'retryPlayback', 'openQualityMenu']) {
        assert.match(nativeVideo, new RegExp(`public (async )?${name}\\(`), `${name} が public でない`);
    }
    assert.doesNotMatch(nativeVideo, /defineExpose/);
});

test('シークは配信 (ライブ) では何もしない', () => {
    assert.match(methodBody(nativeVideo, 'seekRecorded'), /if \(this\.isLive \|\| !Number\.isFinite\(position\)\) return;/);
});

test('getPosition / getDuration は iOS の HLS オフセットを足さず、ライブは 0 を返す', () => {
    assert.match(methodBody(nativeVideo, 'getPosition'), /this\.isLive === true \? 0 : resolveNativePlaybackPosition\(this\.displayPosition\)/);
    assert.match(methodBody(nativeVideo, 'getDuration'), /this\.isLive === true \? 0 : resolveNativePlaybackDuration\(this\.totalDuration\)/);
    assert.doesNotMatch(methodBody(nativeVideo, 'getPosition'), /getHlsOffset/);
});

test('CM 区間は getCmBlocks(chapters) から作る', () => {
    assert.match(nativeVideo, /import \{ getCmBlocks \} from '\.\.\/\.\.\/\.\.\/\.\.\/src\/util\/CmSkipUtil'/);
    assert.match(nativeVideo, /toNativeCmRanges\(getCmBlocks\(this\.chapters\)\)/);
});

test('操作バーの子へ新しい props と emit が届く', () => {
    for (const binding of [':buffered-end="bufferedEnd"', ':visible="controlsVisible"', ':reloading="isReloading"', ':cm-ranges="cmRanges"', ':quality-options="qualityOptions"', ':current-quality-mode="effectiveQualityMode"']) {
        assert.ok(nativeVideo.includes(binding), `${binding} が無い`);
    }
    assert.match(controls, /\$emit\('qualityChange', mode\)/);
    assert.match(controls, /\$emit\(after === true \? 'interaction-start' : 'interaction-end'\)/);
});

test('設定メニューは .menu-card を使い、画質項目は選択肢が無いと出さない', () => {
    assert.match(controls, /<v-card class="menu-card native-video-quality-card" theme="dark">/);
    assert.match(controls, /<div class="menu-card-body">/);
    assert.match(controls, /v-if="showQualityButton"/);
    assert.match(controls, /get showQualityButton\(\): boolean \{\s*return this\.qualityOptions\.length > 0;/);
});

test('画質メニューを開いている間は操作中扱いにして自動非表示を止める', () => {
    assert.match(controls, /get isInteracting\(\): boolean \{\s*return this\.pointerActive \|\| this\.focusActive \|\| this\.menuActive;/);
    assert.match(controls, /@update:model-value="onMenuUpdate"/);
});

test('再生ボタンの動作は純粋関数 (resolveNativeToggleAction) を通る', () => {
    assert.match(nativeVideo, /resolveNativeToggleAction\(\{ isPlaying: this\.isPlaying, wantsPlayback: this\.wantsPlayback \}\) === 'play'/);
});

test('バッファ済みの終端は bufferedSec を絶対位置へ直して渡す', () => {
    assert.match(nativeVideo, /resolveNativeBufferedEnd\(\{ isLive: this\.isLive, anchor: this\.bufferedAnchor, bufferedSec: this\.bufferedSec \}\)/);
});

test('NativeVideo の再生バーは DPlayer と同じ位置から音量・設定・全画面を操作できる', () => {
    assert.match(controls, /@click="\$emit\('togglePlay'\)"[\s\S]*@click="\$emit\('toggleMute'\)"[\s\S]*class="native-video-time"/);
    assert.match(controls, /@click="\$emit\('reload'\)"[\s\S]*@click="\$emit\('capture'\)"[\s\S]*aria-label="設定"[\s\S]*@click="\$emit\('toggleFullscreen'\)"/);
    assert.match(nativeVideo, /@rate-change="changePlaybackRate"/);
    assert.match(nativeVideo, /@volume-change="changeVolume"/);
});

test('録画 HLS の読み直し (シーク) は、読み込みの前に映像の矩形を送り直す (iOS で描画先が作り直されるため)', () => {
    const body = methodBody(nativeVideo, 'startRecordedHls');
    const sync = body.indexOf('this.syncRect()');
    const load = body.indexOf('loadNativePlayer(');
    assert.ok(sync !== -1 && load !== -1 && sync < load, 'loadNativePlayer の前に syncRect を呼ぶ');
});

test('字幕が使えるときは、操作バーに字幕の切り替えボタンが出る (設定メニューの中だけにしない)', () => {
    const button = controls.match(/<v-btn v-if="hasSubtitles"[^>]*native-video-subtitle-toggle[\s\S]*?<\/v-btn>/);
    assert.notEqual(button, null, '字幕ボタンが無い');
    assert.match(button[0], /@click="\$emit\('toggleSubtitles'\)"/);
    assert.match(button[0], /aria-pressed="subtitlesVisible"/);
    assert.match(nativeVideo, /@toggle-subtitles="toggleSubtitles"/);
});
