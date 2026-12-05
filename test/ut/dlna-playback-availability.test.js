'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
    resolvePlaybackAvailability,
    resolveResourceRoute,
    supportsTimeSeekFromProtocolInfo,
} = require('../../dist/model/dlna/playback/DlnaPlaybackAvailability');

const http = (overrides = {}) => ({
    index: 1,
    url: 'http://10.0.0.1/a',
    protocolInfo: 'http-get:*:video/mpeg:DLNA.ORG_PN=MPEG_TS_HD',
    isDtcp: false,
    isOriginal: true,
    isConverted: false,
    isMoveOnly: false,
    variantKind: 'main',
    qualityLabel: 'HD',
    durationMs: 1800000,
    resolution: '1920x1080',
    videoCodec: 'H.264',
    bitrate: null,
    sizeBytes: 1000,
    cleartextSizeBytes: null,
    ...overrides,
});

const dtcp = (overrides = {}) =>
    http({
        protocolInfo: 'http-get:*:application/x-dtcp1:DTCP1HOST=10.0.0.1',
        isDtcp: true,
        ...overrides,
    });

const base = (overrides = {}) => ({
    deviceOnline: true,
    itemStale: false,
    sidecarAvailable: true,
    credentialsConfigured: true,
    accessAllowed: true,
    metadata: { isItem: true, resources: [http()] },
    ...overrides,
});

test('非保護の動画 MIME の版があれば available で、候補の版を番号つきで返す', () => {
    const result = resolvePlaybackAvailability(base());
    assert.equal(result.status, 'available');
    assert.equal(result.reason, null);
    assert.deepEqual(result.resources, [
        {
            index: 1,
            label: 'HD',
            isOriginal: true,
            isConverted: false,
            isMoveOnly: false,
            isDtcp: false,
            mimeType: 'video/mpeg',
            durationMs: 1800000,
            resolution: '1920x1080',
            videoCodec: 'H.264',
            supportsTimeSeek: false,
        },
    ]);
});

test('再生候補の MIME 型は有効な動画 type/subtype だけを返し、不明値は null にする', () => {
    const result = resolvePlaybackAvailability(base({
        metadata: {
            isItem: true,
            resources: [
                http({ protocolInfo: 'http-get:*:video/vnd.dlna.mpeg-tts:*' }),
                http({ index: 2, protocolInfo: 'http-get:*:application/octet-stream:*' }),
                http({ index: 3, protocolInfo: 'http-get:*:video/mp2t; charset=utf-8:*' }),
            ],
        },
    }));
    assert.deepEqual(result.resources.map(resource => resource.mimeType), ['video/vnd.dlna.mpeg-tts', null, null]);
});

test('DTCP-IP の版は protocolInfo の CONTENTFORMAT から動画 MIME 型を取り出す (実機 DMR-BRW560 の形)', () => {
    // 実機の protocolInfo。3 番目の項目は application/x-dtcp1 で、動画の型は CONTENTFORMAT の中にある
    const dtcp = 'http-get:*:application/x-dtcp1;DTCP1HOST=192.168.0.97;DTCP1PORT=60010;CONTENTFORMAT="video/vnd.dlna.mpeg-tts":DLNA.ORG_PN=AVC_TS_JP_AAC_T;DLNA.ORG_OP=10';
    const result = resolvePlaybackAvailability(base({
        credentialsConfigured: true,
        metadata: {
            isItem: true,
            resources: [
                http({ protocolInfo: dtcp, isDtcp: true }),
                http({ index: 2, protocolInfo: 'http-get:*:application/x-dtcp1;DTCP1HOST=192.168.0.97;DTCP1PORT=60010;CONTENTFORMAT="video/mp4":*', isDtcp: true }),
                // 動画でない・不正な CONTENTFORMAT と、CONTENTFORMAT の無い DTCP-IP は null (画面は通常の動画として扱う)
                http({ index: 3, protocolInfo: 'http-get:*:application/x-dtcp1;CONTENTFORMAT="audio/mpeg":*', isDtcp: true }),
                http({ index: 4, protocolInfo: 'http-get:*:application/x-dtcp1:*', isDtcp: true }),
                http({ index: 5, protocolInfo: 'http-get:*:application/x-dtcp1;CONTENTFORMAT="video/bad type":*', isDtcp: true }),
            ],
        },
    }));
    assert.deepEqual(result.resources.map(resource => resource.mimeType), ['video/vnd.dlna.mpeg-tts', 'video/mp4', null, null, null]);
});

test('各状態を返す (権限・項目・機器・sidecar・版・保護の順)', () => {
    assert.equal(resolvePlaybackAvailability(base({ accessAllowed: false })).status, 'not-authorized');
    assert.equal(resolvePlaybackAvailability(base({ itemStale: true })).status, 'stale');
    assert.equal(resolvePlaybackAvailability(base({ deviceOnline: false })).status, 'device-offline');
    assert.equal(resolvePlaybackAvailability(base({ sidecarAvailable: false })).status, 'sidecar-unavailable');
    assert.equal(resolvePlaybackAvailability(base({ metadata: null })).status, 'sidecar-unavailable');
    assert.equal(resolvePlaybackAvailability(base({ metadata: { isItem: false, resources: [] } })).status, 'no-resource');
    assert.equal(resolvePlaybackAvailability(base({ metadata: { isItem: true, resources: [] } })).status, 'no-resource');
    assert.equal(
        resolvePlaybackAvailability(base({ metadata: { isItem: true, resources: [http({ isMoveOnly: true })] } })).status,
        'no-resource',
    );
    assert.equal(
        resolvePlaybackAvailability(base({ metadata: { isItem: true, resources: [dtcp()] }, credentialsConfigured: false }))
            .status,
        'no-credentials',
    );
    assert.equal(
        resolvePlaybackAvailability(
            base({
                metadata: { isItem: true, resources: [http({ protocolInfo: 'http-get:*:application/x-dtcp2:*', isDtcp: false })] },
            }),
        ).status,
        'unsupported-protection',
    );
});

test('move-only の版は再生候補から除外し、番号は元の 1 始まりのまま', () => {
    const result = resolvePlaybackAvailability(
        base({
            metadata: {
                isItem: true,
                resources: [http({ index: 1, isMoveOnly: true }), http({ index: 2, qualityLabel: 'SD' })],
            },
        }),
    );
    assert.equal(result.status, 'available');
    assert.deepEqual(
        result.resources.map(r => [r.index, r.label]),
        [[2, 'SD']],
    );
});

test('DTCP-IP は実機未検証のため unconfirmed (available にしない)。未検証機種の扱いは判定に影響しない', () => {
    const result = resolvePlaybackAvailability(base({ metadata: { isItem: true, resources: [dtcp()] } }));
    assert.equal(result.status, 'unconfirmed');
    assert.equal(result.resources[0].isDtcp, true);
    assert.equal(result.reason, '再生できるかを実機で確認できていない版です');
});

test('動画でない MIME の HTTP 版は unconfirmed、動画の HTTP 版と併存すれば available', () => {
    const octet = http({ protocolInfo: 'http-get:*:application/octet-stream:*', index: 1 });
    assert.equal(resolvePlaybackAvailability(base({ metadata: { isItem: true, resources: [octet] } })).status, 'unconfirmed');
    const mixed = resolvePlaybackAvailability(
        base({ metadata: { isItem: true, resources: [dtcp({ index: 1 }), http({ index: 2 })] } }),
    );
    assert.equal(mixed.status, 'available');
    assert.deepEqual(mixed.resources.map(r => r.index), [1, 2]);
});

test('原本・変換版・原本不明を区別して返す (不明は null)', () => {
    const result = resolvePlaybackAvailability(
        base({
            metadata: {
                isItem: true,
                resources: [
                    http({ index: 1, isOriginal: true, isConverted: false }),
                    http({ index: 2, isOriginal: false, isConverted: true, qualityLabel: 'Mobile' }),
                    http({ index: 3, isOriginal: null, isConverted: null, qualityLabel: null, resolution: null }),
                ],
            },
        }),
    );
    assert.deepEqual(
        result.resources.map(r => [r.index, r.isOriginal, r.isConverted]),
        [
            [1, true, false],
            [2, false, true],
            [3, null, null],
        ],
    );
    assert.equal(result.resources[2].label, '版 3');
});

test('時間シークは DLNA.ORG_OP の先頭桁が 1 のときだけ true (Byte Range の 2 桁目では true にしない)', () => {
    assert.equal(supportsTimeSeekFromProtocolInfo('http-get:*:video/mpeg:DLNA.ORG_OP=10;DLNA.ORG_CI=0'), true);
    assert.equal(supportsTimeSeekFromProtocolInfo('http-get:*:video/mpeg:DLNA.ORG_OP=11'), true);
    assert.equal(supportsTimeSeekFromProtocolInfo('http-get:*:video/mpeg:DLNA.ORG_OP=01'), false);
    assert.equal(supportsTimeSeekFromProtocolInfo('http-get:*:video/mpeg:DLNA.ORG_OP=00'), false);
    assert.equal(supportsTimeSeekFromProtocolInfo('http-get:*:video/mpeg:*'), false);
    assert.equal(supportsTimeSeekFromProtocolInfo('http-get:*:video/mpeg:DLNA.ORG_OP=1'), false);
    const result = resolvePlaybackAvailability(
        base({ metadata: { isItem: true, resources: [http({ protocolInfo: 'http-get:*:video/mpeg:DLNA.ORG_OP=10' })] } }),
    );
    assert.equal(result.resources[0].supportsTimeSeek, true);
});

test('非保護の版が DTCP.COM_FLAGS を持っていても未対応の保護とみなさない', () => {
    const route = resolveResourceRoute(
        http({ protocolInfo: 'http-get:*:video/mpeg:DTCP.COM_FLAGS=0000' }),
        true,
    );
    assert.equal(route, 'http');
});

test('経路は DTCP-IP・未対応・認証情報なしを区別する', () => {
    assert.equal(resolveResourceRoute(http(), true), 'http');
    assert.equal(resolveResourceRoute(dtcp(), true), 'dtcp');
    assert.equal(resolveResourceRoute(dtcp(), false), 'dtcp-no-credentials');
    assert.equal(resolveResourceRoute(http({ protocolInfo: 'http-get:*:application/x-dtcp2:*' }), true), 'unsupported');
});
