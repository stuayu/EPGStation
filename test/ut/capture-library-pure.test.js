'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const { insertCaptureExif, buildKonomiCaptureMetadata } = require('../../dist/util/CaptureExifUtil');
const {
    CAPTURE_MAX_BYTES,
    buildCaptureStoredName,
    computeCaptureSha256,
    detectCaptureImageKind,
    inspectCaptureImage,
} = require('../../dist/model/capture/CaptureImageInspector');
const { resolveCaptureFilePath } = require('../../dist/model/capture/CaptureStorePath');
const { mapCaptureMetadata } = require('../../dist/model/capture/CaptureMetadataMapper');
const {
    normalizeCaptureSearchCondition,
    normalizeCaptureTags,
    normalizeCaptionText,
    toCaptureItem,
    isCaptureOwnedBy,
} = require('../../dist/model/capture/CaptureOptionUtil');
const { resolveCaptureHttpError } = require('../../dist/model/capture/CaptureErrorUtil');
const { buildCaptureAlbums } = require('../../dist/model/api/capture/CaptureApiModel');
const { isAdminApiPath } = require('../../dist/model/auth/AuthGuard');

// JPEG (SOF0: 幅 32 / 高さ 16)
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x10, 0x00, 0x20, 0x01, 0x01, 0x11, 0x00, 0xff, 0xd9]);
const png = (width, height) => {
    const bytes = new Uint8Array(33);
    bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
    const view = new DataView(bytes.buffer);
    view.setUint32(16, width);
    view.setUint32(20, height);
    return bytes;
};

test('マジックバイトで JPEG / PNG を判定し、拡張子や Content-Type は見ない', () => {
    assert.equal(detectCaptureImageKind(JPEG), 'jpeg');
    assert.equal(detectCaptureImageKind(png(1, 1)), 'png');
    assert.equal(detectCaptureImageKind(new TextEncoder().encode('GIF89a')), null);
    assert.equal(detectCaptureImageKind(new TextEncoder().encode('<script>')), null);
    assert.equal(detectCaptureImageKind(new Uint8Array([0xff, 0xd8])), null);
});

test('JPEG の SOF と PNG の IHDR から寸法を読む。壊れた寸法は受理して null にする', () => {
    const jpeg = inspectCaptureImage(JPEG);
    assert.deepEqual([jpeg.kind, jpeg.mimeType, jpeg.extension, jpeg.width, jpeg.height], ['jpeg', 'image/jpeg', 'jpg', 32, 16]);
    const p = inspectCaptureImage(png(640, 360));
    assert.deepEqual([p.mimeType, p.extension, p.width, p.height], ['image/png', 'png', 640, 360]);
    // 寸法が無い JPEG (SOF が無い) は画像として受理する
    const bare = inspectCaptureImage(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x02, 0xff, 0xd9]));
    assert.equal(bare.width, null);
    assert.equal(bare.height, null);
});

test('サイズ上限と空のデータは拒否し、保存名は sha256 からだけ作る', () => {
    assert.equal(inspectCaptureImage(new Uint8Array(0)), null);
    const over = new Uint8Array(CAPTURE_MAX_BYTES + 1);
    over.set([0xff, 0xd8, 0xff]);
    assert.equal(inspectCaptureImage(over), null);
    const sha = computeCaptureSha256(JPEG);
    assert.match(sha, /^[0-9a-f]{64}$/);
    assert.equal(buildCaptureStoredName(sha, 'jpg'), `${sha}.jpg`);
    assert.throws(() => buildCaptureStoredName('../../etc/passwd', 'jpg'), /InvalidCaptureSha256/);
    assert.throws(() => buildCaptureStoredName(sha.toUpperCase(), 'png'), /InvalidCaptureSha256/);
});

test('保存先からの相対パスは root の外へ出ないものだけ解決する', () => {
    const root = path.resolve('/srv/epgs/captures');
    assert.equal(resolveCaptureFilePath(root, 'abc.jpg'), path.join(root, 'abc.jpg'));
    assert.equal(resolveCaptureFilePath(root, 'sub/abc.jpg'), path.join(root, 'sub', 'abc.jpg'));
    assert.equal(resolveCaptureFilePath(root, '..evil.jpg'), path.join(root, '..evil.jpg'));
    assert.equal(resolveCaptureFilePath(root, '../secret.key'), null);
    assert.equal(resolveCaptureFilePath(root, 'a/../../secret.key'), null);
    assert.equal(resolveCaptureFilePath(root, '/etc/passwd'), null);
    assert.equal(resolveCaptureFilePath(root, 'a\0b.jpg'), null);
    assert.equal(resolveCaptureFilePath(root, ''), null);
    assert.equal(resolveCaptureFilePath(root, '.'), null);
});

const epgs = (overrides = {}) => ({
    schema_version: 1,
    series_title: 'シリーズ',
    season_number: null,
    episode_number: 4,
    episode_title: '第4話',
    channel_name: '局',
    broadcast_time: '2026-11-28T21:00:00+09:00',
    broadcast_comment: null,
    air_type: null,
    source_type: null,
    recording_mode: null,
    recording_quality: null,
    is_superimpose_composited: true,
    ...overrides,
});

const konomi = (overrides = {}) =>
    buildKonomiCaptureMetadata({
        captured_at: '2026-11-28T21:05:00+09:00',
        network_id: 32736,
        service_id: 1024,
        event_id: 9,
        title: '番組',
        description: '',
        start_time: '2026-11-28T21:00:00+09:00',
        end_time: '2026-11-28T21:30:00+09:00',
        duration: 1800,
        is_caption_composited: true,
        is_comment_composited: false,
        captured_playback_position: 300,
        ...overrides,
    });

test('EPGS1 の録画キャプチャを DB の列へ写す (撮影日時・放送日時・再生位置・話数)', () => {
    const exif = { konomi: konomi(), epgs: epgs(), software: 'EPGStation v2', dateTimeOriginal: null };
    const meta = mapCaptureMetadata(exif, 1);
    assert.equal(meta.capturedAt, Date.parse('2026-11-28T21:05:00+09:00'));
    assert.equal(meta.broadcastAt, Date.parse('2026-11-28T21:00:00+09:00'));
    assert.equal(meta.networkId, 32736);
    assert.equal(meta.serviceId, 1024);
    assert.equal(meta.eventId, 9);
    assert.equal(meta.seriesTitle, 'シリーズ');
    assert.equal(meta.episodeNumber, 4);
    assert.equal(meta.channelName, '局');
    assert.equal(meta.playbackPosition, 300);
    assert.equal(meta.isSuperimposeComposited, true);
    assert.equal(meta.isCaptionComposited, true);
    assert.equal(meta.source, 'epgstation');
});

test('KonomiTV の欠損 sentinel (network_id -1・2000 年の時刻・放送休止) は値なしとして扱う', () => {
    const sentinel = konomi({
        network_id: -1,
        service_id: -1,
        event_id: -1,
        title: '放送休止',
        start_time: '2000-01-01T00:00:00+09:00',
        end_time: '2000-01-01T00:00:00+09:00',
        duration: 0,
    });
    const meta = mapCaptureMetadata({ konomi: sentinel, epgs: null, software: 'KonomiTV 1', dateTimeOriginal: null }, 5);
    assert.equal(meta.networkId, null);
    assert.equal(meta.serviceId, null);
    assert.equal(meta.eventId, null);
    assert.equal(meta.title, null);
    assert.equal(meta.broadcastAt, null);
    assert.equal(meta.source, 'konomitv');
});

test('撮影日時は captured_at、無ければ旧キー capture_time、DateTimeOriginal (JST)、取り込み時刻の順に決める', () => {
    const withoutCaptured = { ...konomi(), captured_at: 'bad' };
    assert.equal(
        mapCaptureMetadata({ konomi: withoutCaptured, epgs: null, software: null, dateTimeOriginal: '2026:11:28 21:07:08' }, 1).capturedAt,
        Date.parse('2026-11-28T21:07:08+09:00'),
    );
    const legacy = { ...konomi(), capture_time: '2026-11-28T21:09:00+09:00', captured_at: undefined };
    assert.equal(mapCaptureMetadata({ konomi: legacy, epgs: null, software: null, dateTimeOriginal: null }, 1).capturedAt, Date.parse('2026-11-28T21:09:00+09:00'));
    assert.equal(mapCaptureMetadata({ konomi: null, epgs: null, software: null, dateTimeOriginal: 'bad' }, 777).capturedAt, 777);
});

test('KonomiTV 旧形式で再生位置が無いときは撮影時刻と開始時刻の差で補い、EPGStation 形式では補わない', () => {
    const noPosition = { ...konomi(), captured_playback_position: undefined };
    const kt = mapCaptureMetadata({ konomi: noPosition, epgs: null, software: 'KonomiTV 1', dateTimeOriginal: null }, 1);
    assert.equal(kt.playbackPosition, 5 * 60);
    const ep = mapCaptureMetadata({ konomi: noPosition, epgs: epgs(), software: 'EPGStation', dateTimeOriginal: null }, 1);
    assert.equal(ep.playbackPosition, null);
});

test('作成元は Software と EPGS1 の有無で判定し、どちらも無ければ import', () => {
    assert.equal(mapCaptureMetadata({ konomi: null, epgs: null, software: null, dateTimeOriginal: null }, 1).source, 'import');
    assert.equal(mapCaptureMetadata({ konomi: null, epgs: epgs(), software: null, dateTimeOriginal: null }, 1).source, 'epgstation');
});

test('タグは前後の空白を除き、空と重複を捨て、上限を超えると拒否する', () => {
    assert.deepEqual(normalizeCaptureTags([' a ', '', 'a', 'b']), ['a', 'b']);
    assert.throws(() => normalizeCaptureTags(Array.from({ length: 31 }, (_, i) => `t${i}`)), /CaptureTagTooMany/);
    assert.throws(() => normalizeCaptureTags(['x'.repeat(65)]), /CaptureTagTooLong/);
    assert.equal(normalizeCaptionText('  '), null);
    assert.equal(normalizeCaptionText(' 字幕 '), '字幕');
    assert.throws(() => normalizeCaptionText('x'.repeat(10001)), /CaptureCaptionTextTooLong/);
});

test('検索条件は既定値を入れ、件数とページを範囲内に丸める', () => {
    const condition = normalizeCaptureSearchCondition({ limit: 9999, offset: -5 });
    assert.equal(condition.limit, 100);
    assert.equal(condition.offset, 0);
    assert.equal(condition.sort, 'capturedAt');
    assert.equal(condition.order, 'desc');
    assert.equal(normalizeCaptureSearchCondition({ limit: 0 }).limit, 1);
    const filtered = normalizeCaptureSearchCondition({ title: '  ', seriesTitle: ' ABC ', favorite: false, order: 'asc', episodeNumber: 2.7 });
    assert.equal(filtered.title, undefined);
    assert.equal(filtered.seriesTitle, 'ABC');
    assert.equal(filtered.favorite, false);
    assert.equal(filtered.episodeNumber, 2);
    assert.equal(filtered.order, 'asc');
});

test('DB の行を API の応答へ変換し、bigint は数値へ揃える', () => {
    const item = toCaptureItem(
        {
            id: 3,
            sha256: 'a'.repeat(64),
            mimeType: 'image/png',
            width: 1,
            height: 2,
            size: '1234',
            capturedAt: '1700000000000',
            broadcastAt: null,
            networkId: null,
            serviceId: null,
            eventId: null,
            channelName: null,
            title: 't',
            episodeTitle: null,
            seriesTitle: null,
            episodeNumber: null,
            recordedId: null,
            videoFileId: null,
            playbackPosition: '12.5',
            isCaptionComposited: 1,
            isCommentComposited: 0,
            isSuperimposeComposited: 0,
            captionText: null,
            favorite: 1,
            source: 'import',
            createdAt: '5',
        },
        ['x'],
    );
    assert.equal(item.size, 1234);
    assert.equal(item.capturedAt, 1700000000000);
    assert.equal(item.playbackPosition, 12.5);
    assert.equal(item.favorite, true);
    assert.equal(item.isCaptionComposited, true);
    assert.equal(item.createdAt, 5);
    assert.deepEqual(item.tags, ['x']);
});

test('所有者の判定は null 同士 (共有枠) だけを一致させる', () => {
    assert.equal(isCaptureOwnedBy(null, null), true);
    assert.equal(isCaptureOwnedBy(1, 1), true);
    assert.equal(isCaptureOwnedBy(1, null), false);
    assert.equal(isCaptureOwnedBy(null, 1), false);
});

test('業務エラーは HTTP ステータスへ振り分け、未知のものは null', () => {
    assert.equal(resolveCaptureHttpError('CaptureIsNull').code, 404);
    assert.equal(resolveCaptureHttpError('CaptureTooLarge').code, 413);
    assert.equal(resolveCaptureHttpError('CaptureUnsupportedImage').code, 415);
    assert.equal(resolveCaptureHttpError('CaptureAlreadyExists').code, 409);
    assert.equal(resolveCaptureHttpError('constructor'), null);
    assert.equal(resolveCaptureHttpError('boom'), null);
});

test('アルバムは撮影キーが無い行を除き、最新の撮影順に並べ、表紙を最新にする', () => {
    const rows = [
        { id: 1, seriesTitle: 'S', title: 'a', episodeNumber: 1, capturedAt: 100 },
        { id: 2, seriesTitle: 'S', title: 'b', episodeNumber: 1, capturedAt: 300 },
        { id: 3, seriesTitle: null, title: 'c', episodeNumber: null, capturedAt: 200 },
        { id: 4, seriesTitle: 'T', title: 'c', episodeNumber: null, capturedAt: 50 },
    ];
    const series = buildCaptureAlbums(rows, 'series');
    assert.deepEqual(series.map((item) => [item.label, item.count, item.coverCaptureId]), [
        ['S', 2, 2],
        ['T', 1, 4],
    ]);
    assert.deepEqual(buildCaptureAlbums(rows, 'episode').map((item) => item.label), ['S 第1話']);
    // 番組別: b (最新 300) → c (最新 200) → a (最新 100) の順
    assert.deepEqual(buildCaptureAlbums(rows, 'program').map((item) => item.count), [1, 2, 1]);
});

test('キャプチャの DB 再構築 (rebuild) は管理者限定の API パスとして扱う', () => {
    assert.equal(isAdminApiPath('/captures/rebuild'), true);
    assert.equal(isAdminApiPath('/captures/rebuild/'), true);
    assert.equal(isAdminApiPath('/captures'), false);
    assert.equal(isAdminApiPath('/captures/123'), false);
});
