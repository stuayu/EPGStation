'use strict';

/** ネイティブ再生の背景移行・再接続・解放の回帰テスト。純粋な処理は実行し、配線はソースで確かめる */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { loadClientTs } = require('../support/clientTsLoader');

const root = path.resolve(__dirname, '../..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const nativeDir = path.join(root, 'client/src/components/video/native');
const Reconnect = loadClientTs(path.join(nativeDir, 'NativeLiveReconnect.ts')).default;
const intent = loadClientTs(path.join(nativeDir, 'NativeResumeIntent.ts'));

const nativeVideo = read('client/src/components/video/NativeVideo.vue');
const ios = read('mobile/ios/App/App/EpgsNativePlayer.swift');
const iosAudio = read('mobile/ios/App/App/EpgsBackgroundAudio.swift');
const androidDir = 'mobile/android/app/src/main/java/io/github/stuayu/epgstation/';
const androidPlayer = read(`${androidDir}player/EpgsNativePlayerPlugin.kt`);

const between = (source, start, end) => {
    const from = source.indexOf(start);
    const to = source.indexOf(end, from + start.length);
    assert.ok(from !== -1 && to !== -1, `${start} 〜 ${end} が見つからない`);

    return source.slice(from, to);
};

test('ライブの再接続は間隔を広げて 3 回までで打ち切る', () => {
    const reconnect = new Reconnect();
    assert.deepEqual(
        [reconnect.next(), reconnect.next(), reconnect.next(), reconnect.next()],
        [1000, 3000, 10000, null],
    );
    reconnect.reset();
    assert.equal(reconnect.next(), 1000);
});

test('短時間だけ再生できても回数は戻らず、30 秒続けば戻る', () => {
    const reconnect = new Reconnect();
    reconnect.next();
    reconnect.observe(0, true);
    reconnect.observe(29000, true);
    reconnect.observe(29500, false);
    reconnect.observe(40000, true);
    assert.equal(reconnect.attempts, 1);
    reconnect.observe(70000, true);
    assert.equal(reconnect.attempts, 0);
});

test('非表示の直前に OS が止めた再生は再生中と見なし、利用者の一時停止は保つ', () => {
    assert.equal(intent.resolveIntentAtHidden(true, null, 5000), true);
    assert.equal(intent.resolveIntentAtHidden(false, 4500, 5000), true);
    assert.equal(intent.resolveIntentAtHidden(false, 1000, 5000), false);
    assert.equal(intent.resolveIntentAtHidden(false, null, 5000), false);
});

test('停止の引き継ぎは 1 回だけで、期限を過ぎたら使わない', () => {
    intent.setResumePaused(true, 1000);
    assert.equal(intent.consumeResumePaused(2000), true);
    assert.equal(intent.consumeResumePaused(2000), false);
    intent.setResumePaused(true, 1000);
    assert.equal(intent.consumeResumePaused(1000 + intent.RESUME_PAUSED_EXPIRE_MS), false);
});

test('選択中の音声を配信の指定へ直して通知し、読み直しで主音声へ戻す', () => {
    const tracks = [];
    const stop = intent.onAudioTrackSelected(track => tracks.push(track));
    intent.publishAudioTrack(1);
    intent.publishAudioTrack(2);
    intent.publishAudioTrack(null);
    stop();
    intent.publishAudioTrack(1);
    intent.publishAudioTrack(null);
    assert.deepEqual(tracks, ['sub', '2', 'main']);
    for (const view of ['WatchOnAir', 'WatchRecordedStreaming']) {
        const source = read(`client/src/views/${view}.vue`);
        assert.match(source, /getSelectedAudioTrack\(\), 128\)/);
        assert.match(source, /setResumePaused\(event\?\.paused === true \|\| this\.pausedBeforeBackground\)/);
        assert.match(source, /this\.pausedBeforeBackground = .*isPausedByUser/);
    }
});

test('読み直しでは全画面と PiP を保ち、画面を離れるときは全て解除する', () => {
    assert.match(nativeVideo, /clearAll \? releaseNativePlayer\(\) : releaseNativePlayerForReload\(\)/);
    assert.match(
        read('client/src/components/video/native/NativeReloadRelease.ts'),
        /release\(\{ keepPresentation: true \}\)/,
    );
    const iosReload = between(ios, 'private func releaseForReload()', 'private func releaseAll()');
    assert.doesNotMatch(iosReload, /applyFullscreen|stopPictureInPicture|removeFromSuperview/);
    assert.match(ios, /getBool\("keepPresentation"\)/);
    assert.match(androidPlayer, /if \(!keepPresentation\) applyFullscreen\(false\)/);
});

test('一時停止中は背景音声を始めず、復帰にも停止を伝える (iOS / Android)', () => {
    assert.match(iosAudio, /!audioOnly && \(EpgsNativePlayer\.isPlaybackPaused \|\| webPlayerPaused\)/);
    assert.match(iosAudio, /"paused": paused/);
    const stop = between(read(`${androidDir}MainActivity.kt`), 'override fun onStop()', 'override fun onUserLeaveHint()');
    assert.match(stop, /stopKeeper\(\)\s*(?:\/\/[^\n]*\s*)?if \(nativePlayer\?\.isPlaybackPaused\(\) != true && !BackgroundAudio\.webPlayerPaused\)/);
    assert.match(read(`${androidDir}BackgroundAudioPlugin.kt`), /put\("paused", paused\)/);
});

test('WebView の停止は番組更新で消さず、視聴を終了すると解除する', () => {
    const container = read('client/src/components/video/VideoContainer.vue');
    for (const hook of ['created', 'beforeUnmount']) {
        assert.match(between(container, `public ${hook}()`, '\n    }'), /this\.resetWebPlayerPause\(\)/);
    }
    const session = read('client/src/platform/BackgroundAudioSession.ts');
    assert.match(session, /BackgroundAudio\.setPlaybackPaused\(\{ paused \}\)/);
    assert.doesNotMatch(between(session, 'public setContext(', '\n    }'), /setPlaybackPaused/);
    assert.match(iosAudio, /CAPPluginMethod\(name: "setPlaybackPaused"/);
    assert.match(iosAudio, /@objc func setPlaybackPaused[\s\S]*?getBool\("paused"\)[\s\S]*?self\.webPlayerPaused = paused/);
    assert.doesNotMatch(between(iosAudio, 'func setPlaybackContext', 'call.resolve()'), /webPlayerPaused/);
    assert.match(between(iosAudio, 'func clearPlaybackContext', 'call.resolve()'), /webPlayerPaused = false/);
    const android = read(`${androidDir}BackgroundAudioPlugin.kt`);
    assert.match(android, /@PluginMethod\s+fun setPlaybackPaused[\s\S]*?getBoolean\("paused"\)[\s\S]*?BackgroundAudio\.webPlayerPaused = paused/);
    assert.doesNotMatch(between(android, 'fun setPlaybackContext', 'call.resolve()'), /webPlayerPaused/);
    assert.match(between(android, 'fun clearPlaybackContext', 'call.resolve()'), /webPlayerPaused = false/);
    assert.match(between(android, 'fun release(', 'activity.stopService'), /webPlayerPaused = false/);
});

test('audio session は自分で有効にした場合だけ無効にする (iOS)', () => {
    assert.match(iosAudio, /if activatedSession \{[\s\S]{0,120}setActive\(false/);
});

test('失敗・終了では配信と keep を残さない', () => {
    const fail = between(nativeVideo, 'private failWith(', 'public async refreshStats');
    assert.match(fail, /this\.discardPlayback\(\)/);
    assert.match(
        between(nativeVideo, 'private releaseStream()', 'private discardPlayback()'),
        /stopKeep\(\)[\s\S]*streamApi\.stop/,
    );
    assert.match(between(nativeVideo, 'private onNativeState(', 'private onNativeClock('), /this\.releaseStream\(\)/);
});

test('ライブの終了とエラーは再接続へ回し、デコーダ不足は理由を出す', () => {
    assert.match(nativeVideo, /this\.reconnectLive\('配信が終了しました', true\)/);
    assert.match(nativeVideo, /this\.isLive && error\.code !== 'NO_DECODER'\) this\.reconnectLive\(message\)/);
});

test('非表示の時点の意図を保存し、前面復帰でライブを読み直す', () => {
    const body = between(nativeVideo, 'private onVisibilityChange()', 'private listenPictureInPicture');
    assert.match(body, /resolveIntentAtHidden/);
    assert.match(body, /clock\?\.playing === true\) return;/);
    assert.match(body, /this\.isLive \|\|[\s\S]*await this\.recoverStall\(\)/);
});

test('待っている間に視聴先が変わったら、古い結果を入れない', () => {
    const onAir = read('client/src/views/WatchOnAir.vue');
    assert.match(
        onAir,
        /await this\.findJikkyoChannelId\([^\n]*\n[^\n]*\n\s*if \(routeGeneration !== this\.routeGeneration/,
    );
    assert.match(
        read('client/src/views/WatchRecordedStreaming.vue'),
        /routeGeneration !== this\.routeGeneration\) return;/,
    );
});

test('WebView のプレイヤーは、背景から戻ったときの再生状態を 1 回だけ引き継ぐ', () => {
    intent.setResumePaused(false, 1000);
    assert.equal(intent.consumeWebResumeIntent(1001), 'play');
    assert.equal(intent.consumeWebResumeIntent(1002), null);
    intent.setResumePaused(true, 2000);
    assert.equal(intent.consumeResumePaused(2001), true);
    assert.equal(intent.consumeWebResumeIntent(2002), 'pause');
    intent.setResumePaused(false, 3000);
    assert.equal(intent.consumeWebResumeIntent(3000 + intent.RESUME_PAUSED_EXPIRE_MS), null);
});
