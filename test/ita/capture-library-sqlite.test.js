'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { DataSource } = require('typeorm');
const { buildKonomiCaptureMetadata, insertCaptureExif } = require('../../dist/util/CaptureExifUtil');
const CaptureDB = require('../../dist/model/db/CaptureDB').default;
const CaptureStorage = require('../../dist/model/capture/CaptureStorage').default;
const CaptureThumbnailModel = require('../../dist/model/capture/CaptureThumbnailModel').default;
const CaptureApiModel = require('../../dist/model/api/capture/CaptureApiModel').default;
const { getMirakurunProgramId } = require('../../dist/model/api/schedule/EitOnAirResolver');

const distDir = path.join(__dirname, '..', '..', 'dist');
const logger = { getLogger: () => ({ system: { info() {}, warn() {}, error() {}, debug() {} } }) };

// --- 共通の準備 ----------------------------------------------------------------

// JPEG の SOF0 を持つ最小の画像 (幅 32 / 高さ 16)。EXIF を後から挿入する
const BASE_JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x10, 0x00, 0x20, 0x01, 0x01, 0x11, 0x00, 0xff, 0xd9]);

const pngBytes = (width, height, extra = 0) => {
    const bytes = new Uint8Array(33 + extra);
    bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
    const view = new DataView(bytes.buffer);
    view.setUint32(16, width);
    view.setUint32(20, height);
    return bytes;
};

const jstIso = (ms) => {
    const d = new Date(ms + 9 * 60 * 60 * 1000);
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}T${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}+09:00`;
};

const konomiJpeg = (overrides = {}, options = {}) => {
    const startMs = overrides.startMs ?? Date.parse('2026-11-28T12:00:00Z');
    const capturedMs = overrides.capturedMs ?? startMs + 300500;
    const konomi = buildKonomiCaptureMetadata({
        captured_at: jstIso(capturedMs),
        network_id: overrides.networkId ?? 32736,
        service_id: overrides.serviceId ?? 1024,
        event_id: overrides.eventId ?? 123,
        title: overrides.title ?? '番組',
        description: '説明',
        start_time: jstIso(startMs),
        end_time: jstIso(startMs + 1800000),
        duration: 1800,
        is_caption_composited: true,
        is_comment_composited: false,
        captured_playback_position: overrides.position ?? 300.5,
    });
    const epgs =
        options.withEpgs === false
            ? null
            : {
                  schema_version: 1,
                  series_title: overrides.seriesTitle ?? 'テスト作品',
                  season_number: null,
                  episode_number: overrides.episodeNumber ?? 3,
                  episode_title: '第3話',
                  channel_name: overrides.channelName ?? 'テスト局',
                  broadcast_time: jstIso(startMs),
                  broadcast_comment: null,
                  air_type: null,
                  source_type: null,
                  recording_mode: null,
                  recording_quality: null,
                  is_superimpose_composited: false,
              };
    return insertCaptureExif(BASE_JPEG, {
        konomi,
        epgs,
        software: options.software ?? 'EPGStation',
        capturedAt: new Date(capturedMs),
    });
};

const createDataSource = (database) =>
    new DataSource({
        type: 'better-sqlite3',
        database,
        entities: [path.join(distDir, 'db', 'entities', '**', '*.js')],
        migrations: [path.join(distDir, 'db', 'migrations', 'sqlite', '*.js')],
        migrationsRun: false,
        synchronize: false,
        logging: false,
    });

// NOT NULL 列へ型に応じた仮の値を入れて 1 行作る (既存の ITA と同じ方式)
async function insertRow(ds, table, values) {
    const columns = await ds.query(`PRAGMA table_info("${table}")`);
    const names = [];
    const params = [];
    for (const column of columns) {
        if (Object.prototype.hasOwnProperty.call(values, column.name)) {
            names.push(`"${column.name}"`);
            params.push(values[column.name]);
        } else if (column.pk !== 1 && column.notnull === 1 && column.dflt_value === null) {
            names.push(`"${column.name}"`);
            params.push(/int|bigint|real|boolean|numeric/i.test(column.type) ? 0 : '');
        }
    }
    await ds.query(`INSERT INTO "${table}" (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`, params);
}

async function setup() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capture-ita-'));
    const root = path.join(dir, 'captures');
    const ds = createDataSource(path.join(dir, 'epgstation.sqlite'));
    await ds.initialize();
    await ds.runMigrations();
    const op = {
        getConnection: async () => ds,
        getLikeStr: () => 'like',
        convertBoolean: (value) => (value ? 1 : 0),
    };
    const db = new CaptureDB(op);
    const config = { getConfig: () => ({ captureStorageRoot: root, ffmpeg: path.join(dir, 'no-such-ffmpeg') }) };
    const storage = new CaptureStorage(config);
    const thumbnail = new CaptureThumbnailModel(logger, config, storage);
    const api = new CaptureApiModel(logger, db, storage, thumbnail);
    const cleanup = async () => {
        await ds.destroy();
        fs.rmSync(dir, { recursive: true, force: true });
    };
    return { ds, db, storage, thumbnail, api, root, cleanup };
}

// --- マイグレーション ---------------------------------------------------------

test('capture / capture_tag テーブルが sqlite マイグレーションで作られ、一意制約が効く', async () => {
    const env = await setup();
    try {
        const tables = await env.ds.query(`SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('capture', 'capture_tag')`);
        assert.equal(tables.length, 2);
        const indexes = await env.ds.query(`SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'capture'`);
        assert.ok(indexes.some((row) => row.name === 'IDX_capture_sha256'));
        const created = await env.api.upload(null, konomiJpeg(), { captionText: null });
        await assert.rejects(
            env.ds.query(`INSERT INTO "capture" ("filePath","sha256","size","mimeType","capturedAt","createdAt") VALUES ('x.jpg', ?, 1, 'image/jpeg', 0, 0)`, [created.capture.sha256]),
            /UNIQUE/,
        );
    } finally {
        await env.cleanup();
    }
});

// --- アップロード --------------------------------------------------------------

test('capture マイグレーションは全チェーンの中で戻して再適用できる (データを持たない追加テーブル)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capture-migration-'));
    const ds = createDataSource(path.join(dir, 'database.db'));
    await ds.initialize();
    try {
        await ds.runMigrations();
        const hasCapture = async () => (await ds.query(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'capture'`)).length === 1;
        const hasTag = async () => (await ds.query(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'capture_tag'`)).length === 1;
        assert.equal(await hasCapture(), true);
        assert.equal(await hasTag(), true);
        // capture 系のマイグレーションが取り消されるまで新しい順に戻す (後続のマイグレーションが増えても壊れない)
        while (await hasCapture()) {
            await ds.undoLastMigration();
        }
        assert.equal(await hasCapture(), false);
        assert.equal(await hasTag(), false);
        await ds.runMigrations();
        assert.equal(await hasCapture(), true);
        assert.equal(await hasTag(), true);
    } finally {
        await ds.destroy();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('KonomiTV / EPGStation の EXIF から撮影情報を DB に取り込み、同じ画像は既存を返す', async () => {
    const env = await setup();
    try {
        const bytes = konomiJpeg({ position: 300.5 });
        const first = await env.api.upload(null, bytes, { captionText: ' 字幕テキスト ' });
        assert.equal(first.isNew, true);
        const item = first.capture;
        assert.equal(item.mimeType, 'image/jpeg');
        assert.equal(item.width, 32);
        assert.equal(item.height, 16);
        assert.equal(item.source, 'epgstation');
        assert.equal(item.seriesTitle, 'テスト作品');
        assert.equal(item.episodeNumber, 3);
        assert.equal(item.channelName, 'テスト局');
        assert.equal(item.title, '番組');
        assert.equal(item.networkId, 32736);
        assert.equal(item.playbackPosition, 300.5);
        assert.equal(item.isCaptionComposited, true);
        assert.equal(item.captionText, '字幕テキスト');
        assert.match(item.sha256, /^[0-9a-f]{64}$/);
        // 保存名はサーバが sha256 から決める
        assert.equal(fs.existsSync(path.join(env.root, `${item.sha256}.jpg`)), true);

        const again = await env.api.upload(null, bytes, { captionText: null });
        assert.equal(again.isNew, false);
        assert.equal(again.capture.id, item.id);
    } finally {
        await env.cleanup();
    }
});

test('KonomiTV 形式 (XPComment のみ) を取り込み、旧 KonomiTV の再生位置を撮影時刻と開始時刻の差で補う', async () => {
    const env = await setup();
    try {
        const startMs = Date.parse('2026-11-28T12:00:00Z');
        const konomi = buildKonomiCaptureMetadata({
            captured_at: jstIso(startMs + 42000),
            network_id: 32736,
            service_id: 1024,
            event_id: 7,
            title: 'K番組',
            description: '',
            start_time: jstIso(startMs),
            end_time: jstIso(startMs + 1800000),
            duration: 1800,
            is_caption_composited: false,
            is_comment_composited: false,
        });
        const bytes = insertCaptureExif(BASE_JPEG, { konomi, epgs: null, software: 'KonomiTV version 1.0', capturedAt: new Date(startMs) });
        const { capture } = await env.api.upload(null, bytes, { captionText: null });
        assert.equal(capture.source, 'konomitv');
        assert.equal(capture.title, 'K番組');
        assert.equal(capture.seriesTitle, null);
        assert.equal(capture.playbackPosition, 42);
        assert.equal(capture.capturedAt, startMs + 42000);
    } finally {
        await env.cleanup();
    }
});

test('EXIF が無い PNG は画像として受理し、寸法を読み、撮影日時は取り込み時刻にする', async () => {
    const env = await setup();
    try {
        const before = Date.now();
        const { capture, isNew } = await env.api.upload(null, pngBytes(640, 360), { captionText: null });
        assert.equal(isNew, true);
        assert.equal(capture.mimeType, 'image/png');
        assert.equal(capture.width, 640);
        assert.equal(capture.height, 360);
        assert.equal(capture.source, 'import');
        assert.ok(capture.capturedAt >= before - 1000 && capture.capturedAt <= Date.now() + 1000);
        assert.equal(capture.playbackPosition, null);
    } finally {
        await env.cleanup();
    }
});

test('拡張子を信用せず、JPEG / PNG 以外と上限超過を拒否する', async () => {
    const env = await setup();
    try {
        const text = new TextEncoder().encode('<html>not an image</html>');
        await assert.rejects(env.api.upload(null, text, { captionText: null }), /CaptureUnsupportedImage/);
        await assert.rejects(env.api.upload(null, new Uint8Array(0), { captionText: null }), /CaptureUnsupportedImage/);
        const tooLarge = new Uint8Array(20 * 1024 * 1024 + 1);
        tooLarge.set([0xff, 0xd8, 0xff]);
        await assert.rejects(env.api.upload(null, tooLarge, { captionText: null }), /CaptureTooLarge/);
        // 失敗した登録では何も残らない
        assert.deepEqual(fs.existsSync(env.root) ? fs.readdirSync(env.root).filter((name) => !name.startsWith('.')) : [], []);
        assert.equal(await env.db.findBySha256('0'.repeat(64)), null);
    } finally {
        await env.cleanup();
    }
});

test('別の利用者が登録済みの同じ画像は CaptureAlreadyExists になり、内容を明かさない', async () => {
    const env = await setup();
    try {
        const bytes = konomiJpeg({ title: '他人の番組' });
        await env.api.upload(1, bytes, { captionText: null });
        await assert.rejects(env.api.upload(2, bytes, { captionText: null }), /CaptureAlreadyExists/);
        // 同じ利用者なら既存を返す
        const same = await env.api.upload(1, bytes, { captionText: null });
        assert.equal(same.isNew, false);
    } finally {
        await env.cleanup();
    }
});

// --- 所有者の分離 ---------------------------------------------------------------

test('他の利用者のキャプチャは一覧にも詳細にも配信にも出ず、CaptureIsNull になる', async () => {
    const env = await setup();
    try {
        const mine = await env.api.upload(1, konomiJpeg({ title: 'A' }), { captionText: null });
        const other = await env.api.upload(2, konomiJpeg({ title: 'B' }), { captionText: null });
        const listed = await env.api.search(1, {});
        assert.deepEqual(listed.items.map((item) => item.id), [mine.capture.id]);
        await assert.rejects(env.api.getItem(1, other.capture.id), /CaptureIsNull/);
        await assert.rejects(env.api.getFileTarget(1, other.capture.id), /CaptureIsNull/);
        await assert.rejects(env.api.update(1, other.capture.id, { favorite: true }), /CaptureIsNull/);
        await assert.rejects(env.api.delete(1, other.capture.id), /CaptureIsNull/);
        // 他人の削除は失敗し、画像も残る
        assert.equal(fs.existsSync(path.join(env.root, `${other.capture.sha256}.jpg`)), true);
    } finally {
        await env.cleanup();
    }
});

// --- 検索・並び替え・ページング --------------------------------------------------

test('検索条件 (番組名・シリーズ・話数・お気に入り・タグ・撮影日時範囲) とページングが効く', async () => {
    const env = await setup();
    try {
        const base = Date.parse('2026-11-01T00:00:00Z');
        const a = await env.api.upload(null, konomiJpeg({ title: 'ニュース', seriesTitle: 'ABC', episodeNumber: 1, capturedMs: base + 1000 }), { captionText: null });
        const b = await env.api.upload(null, konomiJpeg({ title: 'ドラマ', seriesTitle: 'ABCD', episodeNumber: 2, capturedMs: base + 2000 }), { captionText: null });
        const c = await env.api.upload(null, konomiJpeg({ title: 'ドラマ 再放送', seriesTitle: 'ABC', episodeNumber: 1, capturedMs: base + 3000 }), { captionText: null });
        await env.api.update(null, b.capture.id, { favorite: true, tags: ['推し', ' 推し ', '', '好き'] });

        const byTitle = await env.api.search(null, { title: 'ドラマ' });
        assert.equal(byTitle.total, 2);

        // 完全一致のシリーズ指定はプレフィックスの別シリーズを含まない
        const exactSeries = await env.api.search(null, { seriesTitleExact: 'ABC' });
        assert.deepEqual(exactSeries.items.map((item) => item.id).sort(), [a.capture.id, c.capture.id].sort());
        const partialSeries = await env.api.search(null, { seriesTitle: 'ABC' });
        assert.equal(partialSeries.total, 3);

        const episodeOne = await env.api.search(null, { seriesTitleExact: 'ABC', episodeNumber: 1 });
        assert.equal(episodeOne.total, 2);

        const favorites = await env.api.search(null, { favorite: true });
        assert.equal(favorites.total, 1);
        assert.deepEqual(favorites.items[0].tags, ['好き', '推し']);

        const tagged = await env.api.search(null, { tag: '推し' });
        assert.equal(tagged.total, 1);

        const range = await env.api.search(null, { capturedFrom: base + 1500, capturedTo: base + 3000 });
        assert.equal(range.total, 2);

        // 既定は撮影日時の新しい順。並び順を変えてもページングの総数は変わらない
        const page1 = await env.api.search(null, { limit: 2, offset: 0 });
        assert.equal(page1.total, 3);
        assert.deepEqual(page1.items.map((item) => item.id), [c.capture.id, b.capture.id]);
        const page2 = await env.api.search(null, { limit: 2, offset: 2 });
        assert.deepEqual(page2.items.map((item) => item.id), [a.capture.id]);
        const oldFirst = await env.api.search(null, { order: 'asc', limit: 1 });
        assert.equal(oldFirst.items[0].id, a.capture.id);
    } finally {
        await env.cleanup();
    }
});

test('LIKE の特殊文字 (% と _) は検索語として扱われ、ワイルドカードにならない', async () => {
    const env = await setup();
    try {
        await env.api.upload(null, konomiJpeg({ title: '100%の番組', seriesTitle: 'A', episodeNumber: 1 }), { captionText: null });
        await env.api.upload(null, konomiJpeg({ title: '100円の番組', seriesTitle: 'B', episodeNumber: 2 }), { captionText: null });
        const result = await env.api.search(null, { title: '100%' });
        assert.equal(result.total, 1);
        assert.equal(result.items[0].title, '100%の番組');
    } finally {
        await env.cleanup();
    }
});

// --- 更新・削除・配信 ---------------------------------------------------------

test('タグは正規化され、上限を超えると拒否する。削除は行・タグ・画像を消す', async () => {
    const env = await setup();
    try {
        const { capture } = await env.api.upload(null, konomiJpeg(), { captionText: null });
        const updated = await env.api.update(null, capture.id, { tags: ['a', ' a ', 'b'] });
        assert.deepEqual(updated.tags, ['a', 'b']);
        const tooMany = Array.from({ length: 31 }, (_, i) => `t${i}`);
        await assert.rejects(env.api.update(null, capture.id, { tags: tooMany }), /CaptureTagTooMany/);
        await assert.rejects(env.api.update(null, capture.id, { tags: ['x'.repeat(65)] }), /CaptureTagTooLong/);

        const file = path.join(env.root, `${capture.sha256}.jpg`);
        await env.api.delete(null, capture.id);
        assert.equal(await env.db.findById(capture.id), null);
        assert.deepEqual(await env.db.findTags(capture.id), []);
        assert.equal(fs.existsSync(file), false);
    } finally {
        await env.cleanup();
    }
});

test('DB に書かれた不正なパスは配信先として解決されず、ルート外のファイルを返さない', async () => {
    const env = await setup();
    try {
        const { capture } = await env.api.upload(null, konomiJpeg(), { captionText: null });
        // 外部から DB を書き換えられた想定
        await env.ds.query(`UPDATE "capture" SET "filePath" = ? WHERE "id" = ?`, ['../../etc/passwd', capture.id]);
        await assert.rejects(env.api.getFileTarget(null, capture.id), /CaptureFileIsNull/);
        await env.ds.query(`UPDATE "capture" SET "filePath" = ? WHERE "id" = ?`, [path.resolve(env.root, `${capture.sha256}.jpg`), capture.id]);
        await assert.rejects(env.api.getFileTarget(null, capture.id), /CaptureFileIsNull/);
        await env.ds.query(`UPDATE "capture" SET "filePath" = ? WHERE "id" = ?`, [`${capture.sha256}.jpg`, capture.id]);
        const target = await env.api.getFileTarget(null, capture.id);
        assert.equal(target.mimeType, 'image/jpeg');
        assert.equal(target.filePath, path.join(env.root, `${capture.sha256}.jpg`));
    } finally {
        await env.cleanup();
    }
});

test('縮小版は ffmpeg が使えないとき原寸を返す (一覧を空欄にしない)', async () => {
    const env = await setup();
    try {
        const { capture } = await env.api.upload(null, konomiJpeg(), { captionText: null });
        const target = await env.api.getThumbnailTarget(null, capture.id);
        assert.equal(target.filePath, path.join(env.root, `${capture.sha256}.jpg`));
        assert.equal(target.mimeType, 'image/jpeg');
    } finally {
        await env.cleanup();
    }
});

// --- アルバム -----------------------------------------------------------------

// EXIF の撮影時刻は秒精度のため、撮影順の差は 1 秒以上にする
test('アルバムはシリーズ別・話数別に集計され、最新の撮影を表紙にする', async () => {
    const env = await setup();
    try {
        const base = Date.parse('2026-11-01T00:00:00Z');
        await env.api.upload(null, konomiJpeg({ seriesTitle: 'S', episodeNumber: 1, title: 'x1', capturedMs: base + 1000 }), { captionText: null });
        const latest = await env.api.upload(null, konomiJpeg({ seriesTitle: 'S', episodeNumber: 1, title: 'x2', capturedMs: base + 5000 }), { captionText: null });
        await env.api.upload(null, konomiJpeg({ seriesTitle: 'S', episodeNumber: 2, title: 'x3', capturedMs: base + 3000 }), { captionText: null });
        await env.api.upload(null, konomiJpeg({ title: '番組のみ', capturedMs: base + 4000 }, { withEpgs: false }), { captionText: null });

        const series = await env.api.getAlbums(null, 'series');
        assert.equal(series.items.length, 1);
        assert.equal(series.items[0].count, 3);
        assert.equal(series.items[0].label, 'S');

        const episodes = await env.api.getAlbums(null, 'episode');
        assert.equal(episodes.items.length, 2);
        const first = episodes.items.find((item) => item.episodeNumber === 1);
        assert.equal(first.count, 2);
        assert.equal(first.coverCaptureId, latest.capture.id);
        assert.equal(first.label, 'S 第1話');

        const programs = await env.api.getAlbums(null, 'program');
        // シリーズ名の無い撮影も番組別には出る (番組名があるため)
        assert.ok(programs.items.some((item) => item.label === '番組のみ'));
        assert.equal(programs.items.length, 4);
    } finally {
        await env.cleanup();
    }
});

// --- 撮影位置から録画を開く ---------------------------------------------------------

test('録画の同じ放送 (programId) を探し、録画開始時刻が一致するときだけ再生位置を確定する', async () => {
    const env = await setup();
    try {
        const startMs = Date.parse('2026-11-28T12:00:00Z');
        const programId = getMirakurunProgramId(32736, 1024, 123);
        await insertRow(env.ds, 'recorded', { id: 77, programId, startAt: startMs, endAt: startMs + 1800000, channelId: 1, name: '番組', channelName: 'テスト局' });
        await insertRow(env.ds, 'video_file', { id: 900, recordedId: 77, name: 'a.ts', filePath: 'a.ts', type: 'ts', size: 1 });

        // 録画の開始時刻と撮影時刻 - 再生位置 が一致 → 位置を付ける
        const confirmed = await env.api.upload(null, konomiJpeg({ startMs, capturedMs: startMs + 300500, position: 300.5 }), { captionText: null });
        const target = await env.api.getWatchTarget(null, confirmed.capture.id);
        assert.deepEqual(target, { recordedId: 77, videoFileId: 900, playbackPosition: 300.5, matchedBy: 'program' });

        // 別の録画 (開始時刻が違う) → 録画は開くが位置は付けない
        const unconfirmed = await env.api.upload(null, konomiJpeg({ startMs: startMs + 60000, capturedMs: startMs + 360500, position: 300.5, title: '別' }), { captionText: null });
        const loose = await env.api.getWatchTarget(null, unconfirmed.capture.id);
        assert.equal(loose.recordedId, 77);
        assert.equal(loose.playbackPosition, null);

        // 放送が録画に無い → null
        const none = await env.api.upload(null, konomiJpeg({ eventId: 999, title: '無し' }), { captionText: null });
        assert.equal(await env.api.getWatchTarget(null, none.capture.id), null);
    } finally {
        await env.cleanup();
    }
});

// --- DB 再構築 -----------------------------------------------------------------

test('rebuild は保存先の画像を EXIF から登録し、登録済みは触らず、画像でないものは失敗として数える', async () => {
    const env = await setup();
    try {
        const { capture } = await env.api.upload(7, konomiJpeg({ title: '既存' }), { captionText: null });
        // DB が失われた想定: 既存の画像 (登録済み) と、KonomiTV 旧ファイル名の未登録画像、壊れたファイル
        const konomiName = path.join(env.root, 'Capture_20261128-210500-テスト.jpg');
        fs.writeFileSync(konomiName, konomiJpeg({ title: '再構築', seriesTitle: '旧形式', episodeNumber: 5 }, { withEpgs: false, software: 'KonomiTV version 1' }));
        fs.writeFileSync(path.join(env.root, 'broken.jpg'), Buffer.from('not an image'));
        fs.mkdirSync(path.join(env.root, '.thumbnails'), { recursive: true });
        fs.writeFileSync(path.join(env.root, '.thumbnails', 'ignored.jpg'), konomiJpeg());

        const first = await env.api.rebuild(9);
        assert.deepEqual(first, { scanned: 3, added: 1, skipped: 1, failed: 1 });
        const rebuilt = await env.api.search(9, { title: '再構築' });
        assert.equal(rebuilt.total, 1);
        assert.equal(rebuilt.items[0].source, 'konomitv');
        assert.equal((await env.api.getItem(7, capture.id)).id, capture.id);

        const second = await env.api.rebuild(9);
        assert.deepEqual(second, { scanned: 3, added: 0, skipped: 2, failed: 1 });
    } finally {
        await env.cleanup();
    }
});

// --- 縮小版の生成 (ffmpeg の同時実行数と同一画像の重複) ----------------------------------

// ffmpeg の代わりに、開始と終了を記録して少し待つ POSIX シェルのスタブ。最後の引数へ出力を書く
test('縮小版の生成は同時実行を 2 本までに抑え、同じ画像の同時要求を 1 回にまとめる', { skip: process.platform === 'win32' }, async () => {
    const env = await setup();
    const stub = path.join(path.dirname(env.root), 'fake-ffmpeg.sh');
    const log = path.join(path.dirname(env.root), 'ffmpeg-calls.log');
    fs.writeFileSync(
        stub,
        '#!/bin/sh\nfor last; do :; done\necho start >> "$CAPTURE_FFMPEG_LOG"\nsleep 0.3\nprintf jpg > "$last"\necho end >> "$CAPTURE_FFMPEG_LOG"\n',
        { mode: 0o755 },
    );
    const savedLog = process.env.CAPTURE_FFMPEG_LOG;
    process.env.CAPTURE_FFMPEG_LOG = log;
    try {
        const config = { getConfig: () => ({ captureStorageRoot: env.root, ffmpeg: stub }) };
        const thumbnail = new CaptureThumbnailModel(logger, config, env.storage);
        const api = new CaptureApiModel(logger, env.db, env.storage, thumbnail);
        const ids = [];
        for (let i = 0; i < 5; i++) {
            const { capture } = await api.upload(null, konomiJpeg({ title: `t${i}`, capturedMs: Date.parse('2026-11-01T00:00:00Z') + i * 1000 }), { captionText: null });
            ids.push(capture.id);
        }
        const targets = await Promise.all(ids.map((id) => api.getThumbnailTarget(null, id)));
        assert.ok(targets.every((target) => target.mimeType === 'image/jpeg' && target.filePath.endsWith('.jpg')));
        assert.ok(targets.every((target) => fs.readFileSync(target.filePath, 'utf8') === 'jpg'));

        const events = fs.readFileSync(log, 'utf8').trim().split('\n');
        assert.equal(events.filter((e) => e === 'start').length, 5);
        let running = 0;
        let maxRunning = 0;
        for (const event of events) {
            running += event === 'start' ? 1 : -1;
            maxRunning = Math.max(maxRunning, running);
        }
        assert.ok(maxRunning <= 2, `同時実行が ${maxRunning} 本になった`);

        // 同じ画像を同時に 3 回要求しても生成は 1 回
        fs.rmSync(path.join(env.root, '.thumbnails'), { recursive: true, force: true });
        fs.writeFileSync(log, '');
        await Promise.all([api.getThumbnailTarget(null, ids[0]), api.getThumbnailTarget(null, ids[0]), api.getThumbnailTarget(null, ids[0])]);
        assert.equal(fs.readFileSync(log, 'utf8').trim().split('\n').filter((e) => e === 'start').length, 1);
    } finally {
        if (savedLog === undefined) delete process.env.CAPTURE_FFMPEG_LOG;
        else process.env.CAPTURE_FFMPEG_LOG = savedLog;
        await env.cleanup();
    }
});
