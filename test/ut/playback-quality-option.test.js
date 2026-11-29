'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { createPlaybackQualityOptions } = require('../../dist/util/PlaybackQualityOptionUtil');

const profile = (id, modes) => ({
    id,
    role: id,
    label: id,
    detail: '',
    available: true,
    builtin: true,
    legacy: false,
    modes,
});

test('modes に存在する方式と画質の組み合わせだけを作る', () => {
    const result = createPlaybackQualityOptions(
        [profile('auto', { hls: 0, m2tsll: 1 }), profile('1080p', { hls: 2 })],
        ['hls', 'm2tsll'],
        'hls',
        2,
    );

    assert.deepEqual(
        result.options.map(option => [option.container, option.profile.id, option.mode]),
        [
            ['hls', 'auto', 0],
            ['hls', '1080p', 2],
            ['m2tsll', 'auto', 1],
        ],
    );
});

test('端末非対応の配信方式を一覧から除外する', () => {
    const result = createPlaybackQualityOptions(
        [profile('1080p', { hls: 0, m2tsll: 0, mp4: 1 })],
        ['hls', 'mp4'],
        'hls',
        0,
    );

    assert.deepEqual(
        result.options.map(option => option.container),
        ['hls', 'mp4'],
    );
    assert.equal(
        result.options.some(option => option.container === 'm2tsll'),
        false,
    );
});

test('現在の container と mode の組み合わせを選択中として特定する', () => {
    const result = createPlaybackQualityOptions(
        [profile('1080p', { hls: 0, m2tsll: 0 }), profile('720p', { hls: 1, m2tsll: 1 })],
        ['hls', 'm2tsll'],
        'm2tsll',
        1,
        '1080p',
    );

    assert.equal(result.currentIndex, 3);
    assert.deepEqual(result.options[result.currentIndex], {
        profile: profile('720p', { hls: 1, m2tsll: 1 }),
        container: 'm2tsll',
        mode: 1,
    });
});

const { disambiguatePlaybackLabels } = require('../../dist/util/PlaybackQualityOptionUtil');

test('表示名が衝突するものだけコーデック名で区別する', () => {
    const labels = [
        '低遅延 (M2TS-LL) > 720p',
        '低遅延 (M2TS-LL) > 720p',
        '標準 (HLS) > 1080p 高画質',
        'オリジナル (MPEG-2・端末で変換)',
        'オリジナル (HEVC・無変換)',
    ];
    const profiles = [
        { videoCodec: 'hevc' },
        { videoCodec: 'h264' },
        { videoCodec: 'hevc' },
        { videoCodec: 'mpeg2video' },
        { videoCodec: 'hevc' },
    ];

    assert.deepEqual(disambiguatePlaybackLabels(labels, profiles), [
        '低遅延 (M2TS-LL) > 720p (HEVC)',
        '低遅延 (M2TS-LL) > 720p (H.264)',
        '標準 (HLS) > 1080p 高画質',
        'オリジナル (MPEG-2・端末で変換)',
        'オリジナル (HEVC・無変換)',
    ]);
});

test('original 方式と HLS original-hevc は方式名で区別できるため無変換を重ねない', () => {
    const labels = ['オリジナル (HEVC・無変換)', '標準 (HLS) > オリジナル (HEVC・無変換)'];

    assert.deepEqual(disambiguatePlaybackLabels(labels, [{ videoCodec: 'copy' }, { videoCodec: 'copy' }]), labels);
});

test('コーデックが分からない重複はラベルを変えない', () => {
    const labels = ['MP4 > 720p', 'MP4 > 720p'];

    assert.deepEqual(disambiguatePlaybackLabels(labels, [{}, {}]), labels);
});

const { resolveQualityPanelMaxHeight } = require('../../dist/util/PlaybackQualityOptionUtil');

test('パネル下端が取れないときはプレイヤーの高さでも抑える', () => {
    // iPhone 14 Pro の実測 (プレイヤー 217px / ビューポート 660px)。
    // ビューポート基準だけだと 420px になり画面の上へはみ出していた
    assert.equal(resolveQualityPanelMaxHeight(217, 660), 151);
});

test('広い画面では従来どおり 420px を上限にする', () => {
    assert.equal(resolveQualityPanelMaxHeight(720, 1080), 420);
});

test('プレイヤーが極端に低くても最低限の高さは残す', () => {
    assert.equal(resolveQualityPanelMaxHeight(100, 660), 120);
});

test('大きさが取れないときは既定の 420px を使う', () => {
    assert.equal(resolveQualityPanelMaxHeight(0, 0), 420);
});

test('パネル下端が分かるときはそこからビューポート上端までを使う', () => {
    // 実測 (1280x420): プレイヤー高 356px、パネル下端 344px。
    // プレイヤー高だけだと 290px だが、実際には 344 - 8 = 336px まで使える
    assert.equal(resolveQualityPanelMaxHeight(356, 420, 344), 336);
});

test('全項目が収まるなら必要な高さ以上には広げない', () => {
    // 10 項目 (30px) + ヘッダ 54px = 354px。使える高さが 500px あっても 354px に留める
    assert.equal(resolveQualityPanelMaxHeight(720, 1080, 508, 354), 354);
});

test('必要な高さが使える高さを超えるときは使える高さまでにする', () => {
    // 使えるのは 344 - 8 = 336px。必要な 354px は収まらないのでスクロールさせる
    assert.equal(resolveQualityPanelMaxHeight(356, 420, 344, 354), 336);
});

test('パネル下端が取れても最低限の高さは残す', () => {
    assert.equal(resolveQualityPanelMaxHeight(100, 660, 60), 120);
});

test('現在の方式に一致する profile が無くても、別方式の項目を現在位置にしない', () => {
    const { createPlaybackQualityOptions: create } = require('../../dist/util/PlaybackQualityOptionUtil');
    const profiles = [
        { id: 'auto', modes: { hls: 0 } },
        { id: '1080p', modes: { hls: 0, m2tsll: 0 } },
        { id: '720p', modes: { hls: 1, m2tsll: 1 } },
    ];
    // 選択中は「おまかせ」(HLS にしか無い) だが、再生しているのは m2tsll
    for (const mode of [-1, 0, 1]) {
        const r = create(profiles, ['hls', 'm2tsll'], 'm2tsll', mode, 'auto');
        assert.equal(r.options[r.currentIndex].container, 'm2tsll');
        if (mode >= 0) assert.equal(r.options[r.currentIndex].mode, mode);
    }
});

const { resolveSettingsPanelMaxHeight } = require('../../dist/util/PlaybackQualityOptionUtil');

test('設定パネルは全項目が収まるなら必要な高さ以上に広げない', () => {
    // 1280x420: パネル下端 350px、プレイヤー上端 48px。必要高さ 224px で足りるので広げない
    assert.equal(resolveSettingsPanelMaxHeight(48, 350, 224), 224);
});

test('設定パネルはプレイヤーの上端までしか広げない (.dplayer は overflow:hidden)', () => {
    // 393x800: プレイヤー上端 48px、パネル下端 213px。必要 224px は入らないので 213 - (48 + 8) = 157px
    assert.equal(resolveSettingsPanelMaxHeight(48, 213, 224), 157);
});

test('設定パネルは画面上端より上へは広げない', () => {
    // プレイヤーが画面外へ出ていても、ビューポート上端 + 余白までに収める
    assert.equal(resolveSettingsPanelMaxHeight(-100, 200, 500), 192);
});

test('設定パネルは極端に狭くても 1 項目ぶんは残す', () => {
    assert.equal(resolveSettingsPanelMaxHeight(40, 45, 224), 30);
});

test('設定パネルは座標が取れないときに既定値を使う', () => {
    assert.equal(resolveSettingsPanelMaxHeight(0, Number.NaN, 0), 420);
});

test('設定パネルは playerTop が NaN なら 0 として扱い、contentHeight が 0 / NaN なら上限だけで決める', () => {
    assert.equal(resolveSettingsPanelMaxHeight(Number.NaN, 200, 500), 192);
    assert.equal(resolveSettingsPanelMaxHeight(48, 300, 0), 244);
    assert.equal(resolveSettingsPanelMaxHeight(48, 300, Number.NaN), 244);
    assert.equal(resolveSettingsPanelMaxHeight(48, 300, -5), 244);
});

test('設定パネルは available が負でも最小高を下回らない', () => {
    assert.equal(resolveSettingsPanelMaxHeight(100, 20, 224), 30);
});
