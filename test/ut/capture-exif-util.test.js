'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { spawnSync } = require('node:child_process');
const { mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { buildKonomiCaptureMetadata, insertCaptureExif, readCaptureExif } = require('../../dist/util/CaptureExifUtil');

const jpeg = () => Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0x4a, 0x46, 0xff, 0xd9]);
const epgs = {
    schema_version: 1, series_title: '作品🎬', season_number: null, episode_number: 3, episode_title: '第1話😀',
    channel_name: '放送局', broadcast_time: '2026-11-28T21:00:00+09:00', broadcast_comment: null,
    air_type: '地上波', source_type: '録画', recording_mode: null, recording_quality: null, is_superimpose_composited: false,
};
const metadata = () => buildKonomiCaptureMetadata({
    captured_at: '2026-11-28T21:05:00+09:00', network_id: 32736, service_id: 1024, event_id: 123,
    title: '番組🎉', description: '説明😀', start_time: '2026-11-28T21:00:00+09:00', end_time: '2026-11-28T21:30:00+09:00',
    duration: 1800, is_caption_composited: true, is_comment_composited: false, captured_playback_position: 300.5,
});

test('KonomiTV / EPGStation メタデータを日本語・絵文字込みで往復する', () => {
    const expected = metadata();
    const actual = readCaptureExif(insertCaptureExif(jpeg(), { konomi: expected, epgs, software: 'EPGStation', capturedAt: new Date('2026-11-28T12:34:56Z') }));
    assert.deepEqual(actual.konomi, expected);
    assert.deepEqual(actual.epgs, epgs);
    assert.equal(actual.dateTimeOriginal, '2026:11:28 21:34:56');
    assert.equal(actual.software, 'EPGStation');
});

test('番組未取得時は仕様の sentinel 値になる', () => {
    assert.deepEqual(buildKonomiCaptureMetadata({ hasProgram: false, captured_at: '2026-11-28T10:00:00+09:00' }), {
        captured_at: '2026-11-28T10:00:00+09:00', network_id: -1, service_id: -1, event_id: -1,
        title: '放送休止', description: '', start_time: '2000-01-01T00:00:00+09:00', end_time: '2000-01-01T00:00:00+09:00',
        duration: 0, is_caption_composited: false, is_comment_composited: false,
    });
});

test('入力日時はミリ秒を落として JST の +09:00 にする', () => {
    const result = buildKonomiCaptureMetadata({ captured_at: '2026-11-28T12:00:00.987Z', start_time: '2026-11-28T12:00:00Z' });
    assert.equal(result.captured_at, '2026-11-28T21:00:00+09:00');
    assert.equal(result.start_time, '2026-11-28T21:00:00+09:00');
});

test('メタデータの URL・パス・トークンらしき値を除去する', () => {
    const result = buildKonomiCaptureMetadata({ title: 'https://secret.example/a', description: 'token=abc', start_time: 'C:\\private\\secret.ts' });
    assert.equal(result.title, '放送休止');
    assert.equal(result.description, '');
    assert.equal(result.start_time, '2000-01-01T00:00:00+09:00');
});

test('内部 IP は Konomi メタデータと EPGStation 拡張の両方から除去する', () => {
    const result = buildKonomiCaptureMetadata({ title: '番組', description: '接続先 192.168.1.20' });
    assert.equal(result.description, '');
    const extension = { ...epgs, broadcast_comment: '録画元 10.0.0.5' };
    const image = insertCaptureExif(jpeg(), { konomi: result, epgs: extension, software: 'EPGStation', capturedAt: new Date('2026-01-01T00:00:00Z') });
    assert.equal(readCaptureExif(image).epgs.broadcast_comment, null);
});

test('既存の EXIF APP1 を置換し、他の JPEG セグメントを維持する', () => {
    const once = insertCaptureExif(jpeg(), { konomi: metadata(), epgs: null, software: 'old', capturedAt: new Date('2026-01-01T00:00:00Z') });
    const twice = insertCaptureExif(once, { konomi: null, epgs: null, software: 'new', capturedAt: new Date('2026-01-02T00:00:00Z') });
    assert.equal(readCaptureExif(twice).konomi, null);
    assert.equal(readCaptureExif(twice).software, 'new');
    let exifApp1Count = 0;
    for (let i = 2; i + 9 < twice.length; i++) {
        if (twice[i] === 0xff && twice[i + 1] === 0xe1 && String.fromCharCode(...twice.subarray(i + 4, i + 10)) === 'Exif\0\0') exifApp1Count++;
    }
    assert.equal(exifApp1Count, 1);
    assert.deepEqual(Array.from(twice.slice(-2)), [0xff, 0xd9]);
});

test('メタデータなしでも EXIF の基本タグだけを出力する', () => {
    const result = readCaptureExif(insertCaptureExif(jpeg(), { konomi: null, epgs: null, software: 'EPGS', capturedAt: new Date('2026-01-01T00:00:00Z') }));
    assert.equal(result.konomi, null);
    assert.equal(result.epgs, null);
    assert.equal(result.software, 'EPGS');
});

test('MM (Big Endian) の EXIF も読み取る', () => {
    // piexifjs 形式と同じ APP1 -> TIFF(MM) -> IFD0 / Exif IFD 配置。
    const toUtf16le = value => {
        const bytes = new Uint8Array(value.length * 2);
        for (let i = 0; i < value.length; i++) { bytes[i * 2] = value.charCodeAt(i) & 255; bytes[i * 2 + 1] = value.charCodeAt(i) >>> 8; }
        return bytes;
    };
    const konomi = metadata();
    const extension = epgs;
    const xpComment = toUtf16le(JSON.stringify(konomi));
    const userComment = Uint8Array.from([0x55, 0x4e, 0x49, 0x43, 0x4f, 0x44, 0x45, 0, ...toUtf16le(`EPGS1:${JSON.stringify(extension)}`)]);
    const software = new TextEncoder().encode('TES\0');
    const date = new TextEncoder().encode('2026:11:28 21:34:56\0');
    const dataStart = 8 + (2 + 3 * 12 + 4) + (2 + 2 * 12 + 4);
    const tiff = new Uint8Array(dataStart + xpComment.length + date.length + userComment.length);
    const view = new DataView(tiff.buffer);
    tiff.set([0x4d, 0x4d]); view.setUint16(2, 42, false); view.setUint32(4, 8, false);
    const writeEntry = (offset, index, tag, type, count, value) => {
        const at = offset + 2 + index * 12;
        view.setUint16(at, tag, false); view.setUint16(at + 2, type, false); view.setUint32(at + 4, count, false); view.setUint32(at + 8, value, false);
        return at + 8;
    };
    view.setUint16(8, 3, false);
    tiff.set(software, writeEntry(8, 0, 0x0131, 2, software.length, 0));
    writeEntry(8, 1, 0x8769, 4, 1, 50);
    let dataOffset = dataStart;
    writeEntry(8, 2, 0x9c9c, 1, xpComment.length, dataOffset); tiff.set(xpComment, dataOffset); dataOffset += xpComment.length;
    view.setUint32(8 + 2 + 3 * 12, 0, false);
    view.setUint16(50, 2, false);
    writeEntry(50, 0, 0x9003, 2, date.length, dataOffset); tiff.set(date, dataOffset); dataOffset += date.length;
    writeEntry(50, 1, 0x9286, 7, userComment.length, dataOffset); tiff.set(userComment, dataOffset);
    view.setUint32(50 + 2 + 2 * 12, 0, false);
    const payload = new Uint8Array(6 + tiff.length); payload.set([0x45, 0x78, 0x69, 0x66, 0, 0]); payload.set(tiff, 6);
    const app1 = new Uint8Array(payload.length + 4); app1.set([0xff, 0xe1, (payload.length + 2) >>> 8, (payload.length + 2) & 255]); app1.set(payload, 4);
    const image = new Uint8Array(4 + app1.length); image.set([0xff, 0xd8]); image.set(app1, 2); image.set([0xff, 0xd9], image.length - 2);
    assert.deepEqual(readCaptureExif(image), { konomi, epgs: extension, dateTimeOriginal: '2026:11:28 21:34:56', software: 'TES' });
});

test('壊れた JPEG・EXIF・JSON は例外を投げず null を返す', () => {
    assert.deepEqual(readCaptureExif(new Uint8Array([1, 2, 3])), { konomi: null, epgs: null, dateTimeOriginal: null, software: null });
    assert.deepEqual(readCaptureExif(Uint8Array.from([0xff, 0xd8, 0xff, 0xe1, 0, 3, 0xff, 0xd9])), { konomi: null, epgs: null, dateTimeOriginal: null, software: null });
    const brokenJson = insertCaptureExif(jpeg(), { konomi: metadata(), epgs: epgs, software: 'broken', capturedAt: new Date('2026-01-01T00:00:00Z') });
    for (let i = 0; i + 1 < brokenJson.length; i++) {
        if (brokenJson[i] === 0x7b && brokenJson[i + 1] === 0) { brokenJson[i + 2] = 0x21; break; }
    }
    assert.equal(readCaptureExif(brokenJson).konomi, null);
    assert.doesNotThrow(() => readCaptureExif(new Uint8Array(64 * 1024 * 1024 + 1)));
    assert.throws(() => insertCaptureExif(new Uint8Array([0, 1]), { konomi: null, epgs: null, software: '', capturedAt: new Date() }));
});

test('exiftool がある環境では生成 EXIF の主要値を確認する', t => {
    const version = spawnSync('exiftool', ['-ver'], { encoding: 'utf8' });
    if (version.error || version.status !== 0) { t.skip('exiftool が未導入'); return; }
    const dir = mkdtempSync(join(tmpdir(), 'capture-exif-'));
    try {
        const file = join(dir, 'capture.jpg');
        writeFileSync(file, insertCaptureExif(jpeg(), { konomi: metadata(), epgs: null, software: 'EPGStation', capturedAt: new Date('2026-11-28T12:34:56Z') }));
        const result = spawnSync('exiftool', ['-j', '-XPComment', '-DateTimeOriginal', file], { encoding: 'utf8' });
        assert.equal(result.status, 0, result.stderr);
        const [item] = JSON.parse(result.stdout);
        assert.equal(item.DateTimeOriginal, '2026:11:28 21:34:56');
        assert.match(item.XPComment, /番組/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
});
