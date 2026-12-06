'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const { loadClientTs } = require('../support/clientTsLoader');

const playback = loadClientTs(path.resolve(__dirname, '../../client/src/util/DlnaPlaybackUtil.ts'));
const itemUtil = loadClientTs(path.resolve(__dirname, '../../client/src/util/DlnaItemUtil.ts'));
const externalUtil = loadClientTs(path.resolve(__dirname, '../../client/src/util/ExternalDlnaParamUtil.ts'));

// サーバの応答 (DlnaPlaybackAvailability) と同じ形
const resource = (overrides = {}) => ({
    index: 1,
    label: 'HD',
    isOriginal: false,
    isConverted: true,
    isMoveOnly: false,
    isDtcp: false,
    mimeType: 'video/mp2t',
    durationMs: 1800000,
    resolution: '1920x1080',
    supportsTimeSeek: false,
    ...overrides,
});

const response = (status, overrides = {}) => ({
    status,
    reason: null,
    resources: [resource({ index: 1, isOriginal: true, label: 'DR' })],
    ...overrides,
});

test('getPlaybackAvailability: サーバの全 status を表示内容へ写す', () => {
    const cases = [
        ['available', true, 'success'],
        ['unconfirmed', true, 'warning'],
        ['no-resource', false, 'error'],
        ['device-offline', false, 'error'],
        ['stale', false, 'warning'],
        ['no-credentials', false, 'error'],
        ['sidecar-unavailable', false, 'error'],
        ['not-authorized', false, 'error'],
        ['unsupported-protection', false, 'error'],
    ];
    for (const [status, canPlay, tone] of cases) {
        const view = playback.getPlaybackAvailability(response(status));
        assert.equal(view.status, status, status);
        assert.equal(view.canPlay, canPlay, `${status} canPlay`);
        assert.equal(view.tone, tone, `${status} tone`);
        assert.ok(view.message.length > 0, `${status} message`);
    }
});

test('getPlaybackAvailability: 各 status の文言は互いに区別できる', () => {
    const messages = [
        'available',
        'unconfirmed',
        'no-resource',
        'device-offline',
        'stale',
        'no-credentials',
        'sidecar-unavailable',
        'not-authorized',
        'unsupported-protection',
    ].map(status => playback.getPlaybackAvailability(response(status)).message);
    assert.equal(new Set(messages).size, messages.length);
});

test('getPlaybackAvailability: unconfirmed は再生を試せるが成功は保証しないと分かる文言になる', () => {
    const view = playback.getPlaybackAvailability(response('unconfirmed'));
    assert.equal(view.canPlay, true);
    assert.match(view.message, /未確認/);
    assert.match(view.message, /保証/);
});

test('getPlaybackAvailability: 候補が無ければ available でも再生不可、文言は対応リソースなし', () => {
    const view = playback.getPlaybackAvailability(response('available', { resources: [] }));
    assert.equal(view.canPlay, false);
    assert.match(view.message, /リソース/);
});

test('getPlaybackAvailability: 想定外の status は再生不可 (status は null)', () => {
    const view = playback.getPlaybackAvailability({ status: 'mystery', reason: null, resources: [resource()] });
    assert.equal(view.canPlay, false);
    assert.equal(view.status, null);
});

test('getPlaybackAvailability: サーバの reason は補足として出し、空なら null', () => {
    assert.equal(
        playback.getPlaybackAvailability(response('stale', { reason: '再同期してください' })).detail,
        '再同期してください',
    );
    assert.equal(playback.getPlaybackAvailability(response('stale', { reason: '' })).detail, null);
    assert.equal(playback.getPlaybackAvailability(response('available')).detail, null);
});

test('getPlaybackAvailability: move-only の版は候補から除き、サーバの順序を保つ', () => {
    const view = playback.getPlaybackAvailability(
        response('available', {
            resources: [
                resource({ index: 1, isMoveOnly: true }),
                resource({ index: 2 }),
                resource({ index: 3, isOriginal: true }),
            ],
        }),
    );
    assert.deepEqual(
        view.resources.map(item => item.index),
        [2, 3],
    );
});

test('再生と移動の判定は独立している: 移動不可でも再生は可、再生不可でも移動の判定は別', () => {
    // 移動は非対応・保護だが、再生は available (保護の有無で再生を止めない)
    const item = {
        kind: 'item',
        title: '保護された録画',
        metadata: {
            isBroadcast: false,
            isProtected: true,
            writeStatus: 'PROTECTED',
            moveSupport: { status: 'unsupported', source: 'metadata' },
        },
        resources: [{ index: 1, isOriginal: true }],
    };
    assert.notEqual(itemUtil.getMoveBlockReason(item), null, '移動は不可');
    assert.equal(playback.getPlaybackAvailability(response('available')).canPlay, true, '再生は可');

    // 逆に、移動は可能だが機器が再生の認可を満たさない場合
    const movable = {
        ...item,
        metadata: {
            isBroadcast: false,
            isProtected: false,
            writeStatus: 'WRITABLE',
            moveSupport: { status: 'supported', source: 'metadata' },
        },
    };
    assert.equal(itemUtil.getMoveBlockReason(movable), null, '移動は可');
    assert.equal(playback.getPlaybackAvailability(response('not-authorized')).canPlay, false, '再生は不可');
});

test('getDefaultPlaybackResource: 原本を優先し、無ければ先頭、移動専用は含めない', () => {
    const original = resource({ index: 3, isOriginal: true });
    assert.equal(playback.getDefaultPlaybackResource([resource({ index: 1 }), original]).index, 3);
    assert.equal(playback.getDefaultPlaybackResource([resource({ index: 2 }), resource({ index: 4 })]).index, 2);
    assert.equal(
        playback.getDefaultPlaybackResource([
            resource({ index: 1, isMoveOnly: true, isOriginal: true }),
            resource({ index: 2 }),
        ]).index,
        2,
    );
    assert.equal(playback.getDefaultPlaybackResource([]), null);
    assert.equal(playback.getDefaultPlaybackResource([resource({ index: 1, isMoveOnly: true })]), null);
});

test('playbackResourceToSummary: 画質表示 (describeDlnaResource) へ渡せる形になり、原本・変換版の区別を保つ', () => {
    const summary = playback.playbackResourceToSummary(
        resource({ index: 2, label: 'HD', isOriginal: false, isConverted: true }),
    );
    assert.equal(summary.index, 2);
    assert.equal(summary.qualityLabel, 'HD');
    assert.equal(summary.isMoveOnly, false);
    assert.equal(itemUtil.describeDlnaResource(summary), '2. HD (変換版)');
    const unknown = playback.playbackResourceToSummary(resource({ isOriginal: null, isConverted: null }));
    assert.equal(itemUtil.describeDlnaResource(unknown).includes('原本か不明'), true);
});

test('buildDlnaStreamPath: 相対 URL で、機器 URL を含まない', () => {
    const src = playback.buildDlnaStreamPath(2, 15, 3);
    assert.equal(src, './api/dlna/devices/2/items/15/stream?resource=3');
    assert.equal(src.startsWith('http'), false);
});

test('buildDlnaWatchLocation: 外部録画の視聴画面へ向け、通常録画の識別子を含めない', () => {
    const location = playback.buildDlnaWatchLocation({ deviceId: 2, id: 15, title: '番組 A' }, 3);
    assert.equal(location.path, '/dlna/watch');
    assert.deepEqual(location.query, { deviceId: '2', itemId: '15', resource: '3', title: '番組 A' });
    assert.equal('recordedId' in location.query, false);
    assert.equal('videoFileId' in location.query, false);
});

test('buildDlnaWatchLocation: resource を指定しないと再生画質の選択を視聴画面へ委ねる', () => {
    const location = playback.buildDlnaWatchLocation({ deviceId: 2, id: 15, title: '番組 A' });
    assert.equal(location.path, '/dlna/watch');
    assert.deepEqual(location.query, { deviceId: '2', itemId: '15', title: '番組 A' });
});

test('describeDlnaStreamFailure: 失敗ステータスを理由にする。機器 URL・トークンは含めない', () => {
    for (const status of [400, 404, 409, 416, 502, 503, 500]) {
        const text = playback.describeDlnaStreamFailure(status);
        assert.equal(typeof text, 'string');
        assert.equal(/https?:|token|location/i.test(text), false, text);
    }
    assert.match(playback.describeDlnaStreamFailure(503), /上限/);
    assert.match(playback.describeDlnaStreamFailure(404), /見つかりません/);
    assert.match(playback.describeDlnaStreamFailure(502), /取得に失敗/);
});

test('parseExternalDlnaQuery: 正の整数だけ通し、title は省略可', () => {
    assert.deepEqual(
        externalUtil.parseExternalDlnaQuery({ deviceId: '2', itemId: '15', resource: '1', title: '番組' }),
        {
            deviceId: 2,
            itemId: 15,
            resource: 1,
            title: '番組',
        },
    );
    assert.equal(externalUtil.parseExternalDlnaQuery({ deviceId: '2', itemId: '15', resource: '1' }).title, '外部録画');
    assert.equal(externalUtil.parseExternalDlnaQuery({ deviceId: '0', itemId: '15', resource: '1' }), null);
    assert.equal(externalUtil.parseExternalDlnaQuery({ deviceId: '2', itemId: 'abc', resource: '1' }), null);
    assert.deepEqual(externalUtil.parseExternalDlnaQuery({ deviceId: '2', itemId: '15' }), {
        deviceId: 2,
        itemId: 15,
        resource: null,
        title: '外部録画',
    });
    assert.equal(externalUtil.parseExternalDlnaQuery({ deviceId: '2', itemId: '15', resource: '' }), null);
    assert.equal(externalUtil.parseExternalDlnaQuery({ deviceId: '2', itemId: '15', resource: '-1' }), null);
    assert.equal(externalUtil.parseExternalDlnaQuery({ deviceId: '2', itemId: '15', resource: '1.5' }), null);
    assert.equal(
        externalUtil.parseExternalDlnaQuery({ deviceId: ['2', '9'], itemId: '15', resource: '1' }).deviceId,
        2,
    );
    assert.equal(
        externalUtil.parseExternalDlnaQuery({ deviceId: '2', itemId: '15', resource: '1', title: '  ' }).title,
        '外部録画',
    );
    assert.equal(
        externalUtil.parseExternalDlnaQuery({ deviceId: '2', itemId: '15', resource: '1', title: 'x'.repeat(300) })
            .title.length,
        200,
    );
});

test('ExternalDlna の VideoParam は通常録画の識別子を持たず、履歴キーを作らない', () => {
    const param = externalUtil.buildExternalDlnaParam(
        { deviceId: 2, itemId: 15, resource: 1, title: '番組' },
        './api/dlna/devices/2/items/15/stream?resource=1',
    );
    assert.equal(param.type, 'ExternalDlna');
    assert.equal(param.deviceId, '2');
    assert.equal(param.itemId, '15');
    assert.equal(param.resource, 1);
    assert.equal('videoFileId' in param, false);
    assert.equal('recordedId' in param, false);
    assert.equal(externalUtil.getHistoryVideoFileId(param), null);
});

test('外部録画の Web transport は MPEG-TS と明示された MIME だけ mpegts.js へ渡す', () => {
    for (const mimeType of [
        'video/mp2t',
        'video/mpeg-ts',
        'video/vnd.dlna.mpeg-tts',
        'video/vnd.dlna.mpeg-tts; profile=DLNA',
    ]) {
        assert.equal(externalUtil.getExternalDlnaWebPlaybackType(mimeType), 'mpegts', mimeType);
    }
    for (const mimeType of [null, 'application/octet-stream', 'video/mpeg', 'audio/mp2t']) {
        assert.equal(externalUtil.getExternalDlnaWebPlaybackType(mimeType), 'normal', String(mimeType));
    }
});

test('ネイティブ外部録画 URL は同一ゲートウェイ配下の stream path だけ許可する', () => {
    assert.equal(
        externalUtil.buildExternalDlnaGatewayPath(
            './api/dlna/devices/2/items/15/stream?resource=1',
            'http://127.0.0.1:8100/epg/',
        ),
        '/epg/api/dlna/devices/2/items/15/stream?resource=1',
    );
    assert.equal(
        externalUtil.buildExternalDlnaGatewayPath('https://example.com/stream', 'http://127.0.0.1:8100/'),
        null,
    );
    assert.equal(externalUtil.buildExternalDlnaGatewayPath('./api/videos/1', 'http://127.0.0.1:8100/'), null);
});

test('getHistoryVideoFileId: 通常録画は videoFileId を返し、外部録画の値は混ざらない', () => {
    assert.equal(externalUtil.getHistoryVideoFileId({ type: 'Normal', src: './x', videoFileId: 7 }), 7);
    assert.equal(externalUtil.getHistoryVideoFileId({ type: 'Normal', src: './x' }), null);
    assert.equal(externalUtil.getHistoryVideoFileId({ type: 'Normal', src: './x', videoFileId: 0 }), null);
    // 型で禁止しているが、実行時に紛れ込んでも外部録画なら履歴 ID を返さない
    assert.equal(externalUtil.getHistoryVideoFileId({ type: 'ExternalDlna', videoFileId: 7 }), null);
});

test('getExternalDlnaDisabledFeatures: 外部録画で無効にする機能を理由付きで列挙する', () => {
    const features = externalUtil.getExternalDlnaDisabledFeatures();
    const names = features.map(item => item.feature);
    for (const required of [
        'シーク (時間の移動)',
        '再生位置の保存・レジューム',
        'ニコニコ実況',
        'SNS 投稿',
        'データ放送',
        'チャプター',
        'キャプチャ',
        'オフライン保存',
        '視聴済みの記録',
    ]) {
        assert.ok(names.includes(required), required);
    }
    for (const item of features) {
        assert.ok(item.reason.length > 0, item.feature);
    }
});

test('buildDlnaStreamPath: 開始位置は startMs で付け、0・null・不正値は付けない (HTTP の Range ではない)', () => {
    assert.equal(
        playback.buildDlnaStreamPath(2, 15, 3, 90000),
        './api/dlna/devices/2/items/15/stream?resource=3&startMs=90000',
    );
    for (const value of [null, 0, -1, 1.5, Number.NaN]) {
        assert.equal(
            playback.buildDlnaStreamPath(2, 15, 3, value),
            './api/dlna/devices/2/items/15/stream?resource=3',
            String(value),
        );
    }
    assert.equal(playback.buildDlnaStreamPath(2, 15, 3), './api/dlna/devices/2/items/15/stream?resource=3');
});

test('canStartAtPosition: DTCP-IP・時間シーク広告・長さありの版だけ', () => {
    const ok = resource({ isDtcp: true, supportsTimeSeek: true });
    assert.equal(playback.canStartAtPosition(ok), true);
    assert.equal(playback.canStartAtPosition(null), false);
    // 非保護はサーバが時間指定を 400 にする
    assert.equal(playback.canStartAtPosition({ ...ok, isDtcp: false }), false);
    assert.equal(playback.canStartAtPosition({ ...ok, supportsTimeSeek: false }), false);
    assert.equal(playback.canStartAtPosition({ ...ok, durationMs: null }), false);
    assert.equal(playback.canStartAtPosition({ ...ok, durationMs: 0 }), false);
});

test('parseStartPosition: 秒数・分:秒・時:分:秒を受け、不正値と長さ以上は拒否する', () => {
    const duration = 1800000; // 30 分
    for (const [text, expected] of [
        ['0', 0],
        ['90', 90000],
        ['12:30', 750000],
        [' 5:00 ', 300000],
        ['29:59', 1799000],
    ]) {
        assert.deepEqual(playback.parseStartPosition(text, duration), { ok: true, startMs: expected }, text);
    }
    // 1 時間を超える録画の時:分:秒 (1 時間 2 分 3 秒)
    assert.deepEqual(playback.parseStartPosition('1:02:03', 4000000), { ok: true, startMs: 3723000 });
    for (const text of ['', 'abc', '-1', '1.5', '1:60', '1:2:60', '1:60:00', '1:2:3:4', '12:', ':30', '9999999']) {
        assert.equal(playback.parseStartPosition(text, duration).ok, false, `「${text}」は拒否`);
    }
    // 長さ以上の位置は拒否する (最後の 1 秒手前までは可)
    assert.equal(playback.parseStartPosition('30:00', duration).ok, false);
    assert.equal(playback.parseStartPosition('31:00', duration).ok, false);
});

test('formatStartPosition: 1 時間未満は m:ss、以上は h:mm:ss', () => {
    assert.equal(playback.formatStartPosition(0), '0:00');
    assert.equal(playback.formatStartPosition(750000), '12:30');
    assert.equal(playback.formatStartPosition(3723000), '1:02:03');
    assert.equal(playback.formatStartPosition(-5), '0:00');
});

test('buildExternalDlnaParam: 開始位置を持たせても通常録画の識別子は入れない', () => {
    const target = { deviceId: 1, itemId: 2, resource: 3, title: 't' };
    const param = externalUtil.buildExternalDlnaParam(target, './x?resource=3&startMs=1000', 'video/mpeg', 1000);
    assert.equal(param.startMs, 1000);
    assert.equal('videoFileId' in param, false);
    assert.equal('recordedId' in param, false);
    assert.equal(externalUtil.buildExternalDlnaParam(target, './x', null).startMs, null);
});

test('外部録画: MPEG-2 の MPEG-TS は、端末が変換に対応しているときだけ mpeg2toh264 で再生する (ブラウザは MPEG-2 を復号できず映像が黒くなる)', () => {
    const mime = 'video/vnd.dlna.mpeg-tts';
    for (const codec of ['MPEG-2', 'MPEG2', 'mpeg2video', 'MPEG-2 Video']) {
        assert.equal(externalUtil.isMpeg2VideoCodec(codec), true, codec);
        assert.equal(externalUtil.getExternalDlnaWebPlaybackType(mime, codec, true), 'mpeg2toh264', codec);
        // 端末が変換に対応していなければ従来どおり mpegts.js
        assert.equal(externalUtil.getExternalDlnaWebPlaybackType(mime, codec, false), 'mpegts', codec);
    }
    for (const codec of ['H.264', 'AVC', 'HEVC', null, undefined, '']) {
        assert.equal(externalUtil.isMpeg2VideoCodec(codec), false, String(codec));
        assert.equal(externalUtil.getExternalDlnaWebPlaybackType(mime, codec ?? null, true), 'mpegts', String(codec));
    }
    // MPEG-TS と明示されない MIME は、コーデックにかかわらず通常再生
    assert.equal(externalUtil.getExternalDlnaWebPlaybackType('video/mpeg', 'MPEG-2', true), 'normal');
    assert.equal(externalUtil.getExternalDlnaWebPlaybackType(null, 'MPEG-2', true), 'normal');
});

test('外部録画: VideoParam は機器が広告した映像コーデックを持つ (既定は null)', () => {
    const target = { deviceId: 1, itemId: 2, resource: 3, title: 't' };
    assert.equal(externalUtil.buildExternalDlnaParam(target, './x', 'video/mpeg', null, 'MPEG-2').videoCodec, 'MPEG-2');
    assert.equal(externalUtil.buildExternalDlnaParam(target, './x').videoCodec, null);
});

test('サーバー圧縮の配信 URL: 方式・画質 (プロファイル id)・開始位置 (整数秒) を渡す', () => {
    const util = playback;
    assert.equal(
        util.buildDlnaServerStreamPath(3, 4, 2, 'm2tsll', 'recorded-ts-m2tsll-720p-avc'),
        './api/dlna/devices/3/items/4/m2tsll?resource=2&profile=recorded-ts-m2tsll-720p-avc&ss=0',
    );
    assert.equal(
        util.buildDlnaServerStreamPath(3, 4, 2, 'hls', 'p 1', 125999),
        './api/dlna/devices/3/items/4/hls?resource=2&profile=p+1&ss=125',
    );
    // 1 秒未満・null は ss=0 (ss は配信 API の必須パラメーター。付け忘れると 400 になる)
    assert.equal(
        util.buildDlnaServerStreamPath(1, 1, 1, 'm2tsll', 'x', 999),
        './api/dlna/devices/1/items/1/m2tsll?resource=1&profile=x&ss=0',
    );
    assert.equal(
        util.buildDlnaServerStreamPath(1, 1, 1, 'm2tsll', 'x', null),
        './api/dlna/devices/1/items/1/m2tsll?resource=1&profile=x&ss=0',
    );
});

test('サーバー圧縮の画質の選択肢: 録画 (元 TS) の配信設定から、指定した配信方式のものだけ取り出す', () => {
    const profiles = [
        { id: 'a', name: '720p(M2TS-LL)', container: 'm2tsll' },
        { id: 'b', name: '720p(HLS)', container: 'hls' },
        { id: 'c', name: '480p(M2TS-LL)', container: 'm2tsll' },
        { id: 'd', name: '1080p(M2TS)', container: 'm2ts' },
    ];
    assert.deepEqual(playback.getServerCompressionProfiles(profiles, 'm2tsll'), [
        { id: 'a', name: '720p(M2TS-LL)' },
        { id: 'c', name: '480p(M2TS-LL)' },
    ]);
    assert.deepEqual(playback.getServerCompressionProfiles(profiles, 'hls'), [{ id: 'b', name: '720p(HLS)' }]);
    assert.deepEqual(playback.getServerCompressionProfiles(undefined, 'm2tsll'), []);
});

test('全サービスの録画: 配信 URL に service を付ける (そのまま再生・サーバー圧縮の両方)。不正な値は付けない', () => {
    assert.equal(
        playback.buildDlnaStreamPath(1, 2, 3, null, 16440),
        './api/dlna/devices/1/items/2/stream?resource=3&service=16440',
    );
    assert.equal(
        playback.buildDlnaStreamPath(1, 2, 3, 5000, 16440),
        './api/dlna/devices/1/items/2/stream?resource=3&service=16440&startMs=5000',
    );
    assert.equal(playback.buildDlnaStreamPath(1, 2, 3, null, null), './api/dlna/devices/1/items/2/stream?resource=3');
    assert.equal(playback.buildDlnaStreamPath(1, 2, 3, null, 0), './api/dlna/devices/1/items/2/stream?resource=3');
    assert.equal(
        playback.buildDlnaServerStreamPath(1, 2, 3, 'm2tsll', 'p', null, 16440),
        './api/dlna/devices/1/items/2/m2tsll?resource=3&profile=p&service=16440&ss=0',
    );
    assert.equal(
        playback.buildDlnaServerStreamPath(1, 2, 3, 'hls', 'p', 10000, 16440),
        './api/dlna/devices/1/items/2/hls?resource=3&profile=p&service=16440&ss=10',
    );
    assert.equal(
        playback.buildDlnaServerStreamPath(1, 2, 3, 'hls', 'p', null, null),
        './api/dlna/devices/1/items/2/hls?resource=3&profile=p&ss=0',
    );
});

test('外部録画の既定の再生方式: 保存値をサーバーの配信設定に解決する', () => {
    const profiles = {
        hls: [
            { id: 'recorded-ts-hls-720p-avc', name: '720p' },
            { id: 'recorded-ts-hls-1080p-avc', name: '1080p' },
        ],
        m2tsll: [{ id: 'recorded-ts-m2tsll-720p-avc', name: '720p' }],
    };
    const resolve = value => playback.resolveExternalPlaybackDefault(value, profiles);
    assert.deepEqual(resolve('direct'), { mode: 'direct', profileId: null });
    assert.deepEqual(resolve(playback.DEFAULT_EXTERNAL_PLAYBACK_MPEG2), { mode: 'hls', profileId: 'recorded-ts-hls-1080p-avc' });
    assert.deepEqual(resolve('m2tsll:recorded-ts-m2tsll-720p-avc'), { mode: 'm2tsll', profileId: 'recorded-ts-m2tsll-720p-avc' });
    // 指定のプロファイルが無ければ、同じ方式の 1080 を含むものへ
    assert.deepEqual(resolve('hls:gone'), { mode: 'hls', profileId: 'recorded-ts-hls-1080p-avc' });
    // 不正・未保存はそのまま再生
    assert.deepEqual(resolve(undefined), { mode: 'direct', profileId: null });
    assert.deepEqual(resolve('nonsense'), { mode: 'direct', profileId: null });
    // 圧縮できる設定が無ければそのまま再生
    assert.deepEqual(playback.resolveExternalPlaybackDefault('hls:x', { hls: [], m2tsll: [] }), { mode: 'direct', profileId: null });
});
