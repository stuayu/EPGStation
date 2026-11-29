/** KonomiTV 互換のキャプチャ EXIF をブラウザー標準 API だけで扱う。 */

export interface KonomiCaptureMetadata {
    captured_at: string;
    network_id: number;
    service_id: number;
    event_id: number;
    title: string;
    description: string;
    start_time: string;
    end_time: string;
    duration: number;
    is_caption_composited: boolean;
    is_comment_composited: boolean;
    captured_playback_position?: number;
}

export interface EpgsCaptureExtension {
    schema_version: number | null;
    series_title: string | null;
    season_number: number | null;
    episode_number: number | null;
    episode_title: string | null;
    channel_name: string | null;
    broadcast_time: string | null;
    broadcast_comment: string | null;
    air_type: string | null;
    source_type: string | null;
    recording_mode: string | null;
    recording_quality: string | null;
    is_superimpose_composited: boolean | null;
}

export type KonomiCaptureMetadataInput = Partial<KonomiCaptureMetadata> & { hasProgram?: boolean };

const SENTINEL_TIME = '2000-01-01T00:00:00+09:00';
const MAX_JPEG_SIZE = 64 * 1024 * 1024;
const MAX_IFD_ENTRIES = 256;

const toJstIso = (date: Date): string => {
    const shifted = new Date(date.getTime() + 9 * 60 * 60 * 1000);
    const pad = (n: number, size = 2): string => String(n).padStart(size, '0');
    const datePart = `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())}`;
    const time = `${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}:${pad(shifted.getUTCSeconds())}`;
    return `${datePart}T${time}+09:00`;
};

const normalizeIsoToJst = (value: string, fallback: string): string => {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? fallback : toJstIso(parsed);
};

const hasSensitiveValue = (value: string): boolean => {
    const url = /https?:\/\//i.test(value);
    const internalIp =
        /(?:^|\b)(?:10\.(?:\d{1,3}\.){2}\d{1,3}|127\.(?:\d{1,3}\.){2}\d{1,3}|169\.254\.(?:\d{1,3}\.)\d{1,3}|192\.168\.(?:\d{1,3}\.)\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.(?:\d{1,3}\.)\d{1,3})(?:\b|$)/.test(
            value,
        );
    const path =
        /(?:^|[\\/])(?:[a-z]:[\\/]|Users[\\/]|home[\\/]|private[\\/]|tmp[\\/])/i.test(value) ||
        /(?:^|\s)\/(?:[^/\s]+\/)+[^/\s]*/.test(value) ||
        /(?:^|\s)[a-z]:\\(?:[^\\\s]+\\)*[^\\\s]*/i.test(value) ||
        /\b[^\s/\\]+\.(?:ts|m2ts|mp4|mkv|jpg|jpeg|png|sqlite|db|key|pem)\b/i.test(value);
    const credential = /\b(?:token|secret|password|authorization)\s*[:=]/i.test(value);
    return url || internalIp || path || credential;
};

const safeString = (value: unknown, fallback = ''): string =>
    typeof value === 'string' && !hasSensitiveValue(value) ? value : fallback;

const sanitizeEpgs = (metadata: EpgsCaptureExtension): EpgsCaptureExtension => {
    const sanitized = { ...metadata };
    for (const key of [
        'series_title',
        'episode_title',
        'channel_name',
        'broadcast_time',
        'broadcast_comment',
        'air_type',
        'source_type',
        'recording_mode',
        'recording_quality',
    ] as const) {
        const value = sanitized[key];
        if (typeof value === 'string' && hasSensitiveValue(value)) sanitized[key] = null;
    }
    return sanitized;
};

/** 入力メタデータを正規化し、未取得ライブ番組には互換 sentinel を設定する。 */
export const buildKonomiCaptureMetadata = (input: KonomiCaptureMetadataInput): KonomiCaptureMetadata => {
    const unknownProgram = input.hasProgram === false;
    const capturedAt = input.captured_at ?? toJstIso(new Date());
    const output: KonomiCaptureMetadata = {
        captured_at: normalizeIsoToJst(safeString(capturedAt, SENTINEL_TIME), SENTINEL_TIME),
        network_id: unknownProgram ? -1 : (input.network_id ?? -1),
        service_id: unknownProgram ? -1 : (input.service_id ?? -1),
        event_id: unknownProgram ? -1 : (input.event_id ?? -1),
        title: unknownProgram ? '放送休止' : safeString(input.title, '放送休止'),
        description: unknownProgram ? '' : safeString(input.description),
        start_time: unknownProgram
            ? SENTINEL_TIME
            : normalizeIsoToJst(safeString(input.start_time, SENTINEL_TIME), SENTINEL_TIME),
        end_time: unknownProgram
            ? SENTINEL_TIME
            : normalizeIsoToJst(safeString(input.end_time, SENTINEL_TIME), SENTINEL_TIME),
        duration: unknownProgram ? 0 : (input.duration ?? 0),
        is_caption_composited: input.is_caption_composited ?? false,
        is_comment_composited: input.is_comment_composited ?? false,
    };
    if (input.captured_playback_position !== undefined)
        output.captured_playback_position = input.captured_playback_position;
    return output;
};

const jstExifDate = (date: Date): string => {
    const shifted = new Date(date.getTime() + 9 * 60 * 60 * 1000);
    const pad = (n: number): string => String(n).padStart(2, '0');
    const datePart = `${shifted.getUTCFullYear()}:${pad(shifted.getUTCMonth() + 1)}:${pad(shifted.getUTCDate())}`;
    const timePart = `${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}:${pad(shifted.getUTCSeconds())}`;
    return `${datePart} ${timePart}`;
};

const utf16le = (value: string): Uint8Array => {
    const bytes = new Uint8Array(value.length * 2);
    for (let i = 0; i < value.length; i++) {
        const code = value.charCodeAt(i);
        bytes[i * 2] = code & 0xff;
        bytes[i * 2 + 1] = code >>> 8;
    }
    return bytes;
};

interface Tag {
    tag: number;
    type: number;
    count: number;
    bytes?: Uint8Array;
    value?: number;
}

const ascii = (value: string): Uint8Array => {
    const bytes = new Uint8Array(value.length + 1);
    for (let i = 0; i < value.length; i++) bytes[i] = value.charCodeAt(i) & 0x7f;
    return bytes;
};

const makeExifPayload = (opts: {
    konomi: KonomiCaptureMetadata | null;
    epgs: EpgsCaptureExtension | null;
    software: string;
    capturedAt: Date;
}): Uint8Array => {
    const software = ascii(opts.software);
    const date = ascii(jstExifDate(opts.capturedAt));
    const ifd0: Tag[] = [
        { tag: 0x011a, type: 5, count: 1, bytes: new Uint8Array([0, 0, 0, 72, 0, 0, 0, 1]) },
        { tag: 0x011b, type: 5, count: 1, bytes: new Uint8Array([0, 0, 0, 72, 0, 0, 0, 1]) },
        { tag: 0x0128, type: 3, count: 1, value: 2 },
        { tag: 0x0131, type: 2, count: software.length, bytes: software },
        { tag: 0x0132, type: 2, count: date.length, bytes: date },
        { tag: 0x0213, type: 3, count: 1, value: 1 },
    ];
    if (opts.konomi !== null)
        ifd0.push({
            tag: 0x9c9c,
            type: 1,
            count: utf16le(JSON.stringify(opts.konomi)).length,
            bytes: utf16le(JSON.stringify(opts.konomi)),
        });
    const exif: Tag[] = [
        { tag: 0x9000, type: 7, count: 4, bytes: new Uint8Array([0x30, 0x32, 0x33, 0x30]) },
        { tag: 0x9101, type: 7, count: 4, bytes: new Uint8Array([1, 2, 3, 0]) },
        { tag: 0xa000, type: 7, count: 4, bytes: new Uint8Array([0x30, 0x31, 0x30, 0x30]) },
        { tag: 0xa001, type: 3, count: 1, value: 1 },
        { tag: 0x9003, type: 2, count: date.length, bytes: date },
        { tag: 0x9004, type: 2, count: date.length, bytes: date },
    ];
    if (opts.epgs !== null) {
        const epgs = sanitizeEpgs(opts.epgs);
        const body = utf16le(`EPGS1:${JSON.stringify(epgs)}`);
        const comment = new Uint8Array(8 + body.length);
        comment.set([0x55, 0x4e, 0x49, 0x43, 0x4f, 0x44, 0x45, 0]);
        comment.set(body, 8);
        exif.push({ tag: 0x9286, type: 7, count: comment.length, bytes: comment });
    }
    ifd0.push({ tag: 0x8769, type: 4, count: 1, value: 0 });
    ifd0.sort((a, b) => a.tag - b.tag);
    exif.sort((a, b) => a.tag - b.tag);
    const tiffHeaderLength = 8;
    const ifd0Offset = tiffHeaderLength;
    const ifd0Length = 2 + ifd0.length * 12 + 4;
    const exifOffset = ifd0Offset + ifd0Length;
    const exifLength = 2 + exif.length * 12 + 4;
    const externalStart = exifOffset + exifLength;
    const externalTags = [
        ...ifd0.filter(t => t.bytes && t.bytes.length > 4),
        ...exif.filter(t => t.bytes && t.bytes.length > 4),
    ];
    const externalOffsets = new Map<Tag, number>();
    let externalLength = 0;
    for (const tag of externalTags) {
        externalOffsets.set(tag, externalStart + externalLength);
        externalLength += tag.bytes?.length ?? 0;
    }
    const tiff = new Uint8Array(externalStart + externalLength);
    const view = new DataView(tiff.buffer);
    tiff.set([0x49, 0x49, 42, 0], 0);
    view.setUint32(4, ifd0Offset, true);
    view.setUint16(ifd0Offset, ifd0.length, true);
    view.setUint16(exifOffset, exif.length, true);
    view.setUint32(ifd0Offset + ifd0Length - 4, 0, true);
    view.setUint32(exifOffset + exifLength - 4, 0, true);
    const exifPointerTag = ifd0.find(t => t.tag === 0x8769);
    if (exifPointerTag) exifPointerTag.value = exifOffset;
    let dataOffset = externalStart;
    const writeIfd = (tags: Tag[], offset: number): void => {
        tags.forEach((tag, index) => {
            const at = offset + 2 + index * 12;
            view.setUint16(at, tag.tag, true);
            view.setUint16(at + 2, tag.type, true);
            view.setUint32(at + 4, tag.count, true);
            if (tag.bytes) {
                if (tag.bytes.length <= 4) tiff.set(tag.bytes, at + 8);
                else {
                    view.setUint32(at + 8, dataOffset, true);
                    tiff.set(tag.bytes, dataOffset);
                    dataOffset += tag.bytes.length;
                }
            } else view.setUint32(at + 8, tag.value ?? 0, true);
        });
    };
    writeIfd(ifd0, ifd0Offset);
    writeIfd(exif, exifOffset);
    const payload = new Uint8Array(6 + tiff.length);
    payload.set([0x45, 0x78, 0x69, 0x66, 0, 0]);
    payload.set(tiff, 6);
    return payload;
};

/** JPEG の先頭へ EXIF APP1 を挿入し、既存 Exif APP1 は置き換える。 */
export const insertCaptureExif = (
    jpeg: Uint8Array,
    opts: {
        konomi: KonomiCaptureMetadata | null;
        epgs: EpgsCaptureExtension | null;
        software: string;
        capturedAt: Date;
    },
): Uint8Array => {
    if (jpeg.length < 2 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8) throw new Error('Invalid JPEG SOI');
    const payload = makeExifPayload(opts);
    if (payload.length + 2 > 0xffff) throw new Error('EXIF APP1 segment is too large');
    const segments: Uint8Array[] = [];
    let cursor = 2;
    while (
        cursor + 4 <= jpeg.length &&
        jpeg[cursor] === 0xff &&
        jpeg[cursor + 1] !== 0xda &&
        jpeg[cursor + 1] !== 0xd9
    ) {
        const length = (jpeg[cursor + 2] << 8) | jpeg[cursor + 3];
        if (length < 2 || cursor + 2 + length > jpeg.length) break;
        const isExif =
            jpeg[cursor + 1] === 0xe1 &&
            length >= 8 &&
            jpeg[cursor + 4] === 0x45 &&
            jpeg[cursor + 5] === 0x78 &&
            jpeg[cursor + 6] === 0x69 &&
            jpeg[cursor + 7] === 0x66 &&
            jpeg[cursor + 8] === 0 &&
            jpeg[cursor + 9] === 0;
        if (!isExif) segments.push(jpeg.subarray(cursor, cursor + 2 + length));
        cursor += 2 + length;
    }
    const app1 = new Uint8Array(payload.length + 4);
    app1.set([0xff, 0xe1, (payload.length + 2) >>> 8, (payload.length + 2) & 0xff]);
    app1.set(payload, 4);
    const tail = jpeg.subarray(cursor);
    const out = new Uint8Array(2 + app1.length + segments.reduce((n, s) => n + s.length, 0) + tail.length);
    let offset = 0;
    out.set(jpeg.subarray(0, 2), offset);
    offset += 2;
    out.set(app1, offset);
    offset += app1.length;
    for (const segment of segments) {
        out.set(segment, offset);
        offset += segment.length;
    }
    out.set(tail, offset);
    return out;
};

type Parsed = {
    konomi: KonomiCaptureMetadata | null;
    epgs: EpgsCaptureExtension | null;
    dateTimeOriginal: string | null;
    software: string | null;
};
const EMPTY: Parsed = { konomi: null, epgs: null, dateTimeOriginal: null, software: null };

const decodeUtf16le = (bytes: Uint8Array): string => {
    let result = '';
    for (let i = 0; i + 1 < bytes.length; i += 2) result += String.fromCharCode(bytes[i] | (bytes[i + 1] << 8));
    return result;
};

/** EXIF を安全に読み取る。壊れた JPEG / JSON は空の結果として返す。 */
export const readCaptureExif = (jpeg: Uint8Array): Parsed => {
    try {
        if (jpeg.length > MAX_JPEG_SIZE || jpeg.length < 4 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8) return { ...EMPTY };
        let cursor = 2;
        let payload: Uint8Array | null = null;
        while (cursor + 4 <= jpeg.length) {
            if (jpeg[cursor] !== 0xff) break;
            const marker = jpeg[cursor + 1];
            if (marker === 0xda || marker === 0xd9) break;
            const length = (jpeg[cursor + 2] << 8) | jpeg[cursor + 3];
            if (length < 2 || cursor + 2 + length > jpeg.length) break;
            const isExif =
                marker === 0xe1 &&
                length >= 8 &&
                jpeg[cursor + 4] === 0x45 &&
                jpeg[cursor + 5] === 0x78 &&
                jpeg[cursor + 6] === 0x69 &&
                jpeg[cursor + 7] === 0x66 &&
                jpeg[cursor + 8] === 0 &&
                jpeg[cursor + 9] === 0;
            if (isExif) {
                payload = jpeg.subarray(cursor + 10, cursor + 2 + length);
                break;
            }
            cursor += 2 + length;
        }
        if (!payload || payload.length < 14) return { ...EMPTY };
        const little = payload[0] === 0x49 && payload[1] === 0x49;
        if (!little && !(payload[0] === 0x4d && payload[1] === 0x4d)) return { ...EMPTY };
        const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
        if (view.getUint16(2, little) !== 42) return { ...EMPTY };
        const u16 = (o: number): number | null =>
            o >= 0 && o + 2 <= payload!.length ? view.getUint16(o, little) : null;
        const u32 = (o: number): number | null =>
            o >= 0 && o + 4 <= payload!.length ? view.getUint32(o, little) : null;
        const readIfd = (offset: number): Map<number, { type: number; count: number; value: number }> | null => {
            const count = u16(offset);
            if (count === null || count > MAX_IFD_ENTRIES || offset + 2 + count * 12 + 4 > payload!.length) return null;
            const tags = new Map<number, { type: number; count: number; value: number }>();
            for (let i = 0; i < count; i++) {
                const at = offset + 2 + i * 12;
                const tag = u16(at);
                const type = u16(at + 2);
                const n = u32(at + 4);
                const value = u32(at + 8);
                if (tag === null || type === null || n === null || value === null || n > MAX_JPEG_SIZE) return null;
                tags.set(tag, { type, count: n, value });
            }
            return tags;
        };
        const firstOffset = u32(4);
        if (firstOffset === null || firstOffset < 8) return { ...EMPTY };
        const ifd0 = readIfd(firstOffset);
        if (!ifd0) return { ...EMPTY };
        const exifPointer = ifd0.get(0x8769)?.value;
        const exif =
            exifPointer === undefined
                ? new Map<number, { type: number; count: number; value: number }>()
                : readIfd(exifPointer);
        if (!exif) return { ...EMPTY };
        const tagBytes = (
            ifd: Map<number, { type: number; count: number; value: number }>,
            tagId: number,
        ): Uint8Array | null => {
            const entry = ifd.get(tagId);
            if (!entry) return null;
            const unit =
                entry.type === 3
                    ? 2
                    : entry.type === 4 || entry.type === 9
                      ? 4
                      : entry.type === 5 || entry.type === 10
                        ? 8
                        : 1;
            const length = entry.count * unit;
            if (!Number.isSafeInteger(length) || length < 0 || length > MAX_JPEG_SIZE) return null;
            const entryOffset = ifd === ifd0 ? firstOffset : exifPointer!;
            const index = [...ifd.keys()].indexOf(tagId);
            const valueFieldAt = entryOffset + 2 + index * 12 + 8;
            if (length <= 4) return payload!.subarray(valueFieldAt, valueFieldAt + length);
            if (entry.value < 0 || entry.value + length > payload!.length) return null;
            return payload!.subarray(entry.value, entry.value + length);
        };
        const jsonFrom = (bytes: Uint8Array | null): unknown => {
            if (!bytes) return null;
            try {
                return JSON.parse(decodeUtf16le(bytes).replace(/\0+$/g, ''));
            } catch {
                return null;
            }
        };
        const konomiValue = jsonFrom(tagBytes(ifd0, 0x9c9c));
        const epgsBytes = tagBytes(exif, 0x9286);
        let epgsValue: unknown = null;
        if (epgsBytes && epgsBytes.length >= 8 && String.fromCharCode(...epgsBytes.subarray(0, 8)) === 'UNICODE\0') {
            const body = decodeUtf16le(epgsBytes.subarray(8)).replace(/\0+$/g, '');
            if (body.startsWith('EPGS1:')) {
                try {
                    epgsValue = JSON.parse(body.slice(6));
                } catch {
                    epgsValue = null;
                }
            }
        }
        const softwareBytes = tagBytes(ifd0, 0x0131);
        const dateBytes = tagBytes(exif, 0x9003);
        const parseObject = <T>(value: unknown): T | null =>
            value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as T) : null;
        return {
            konomi: parseObject<KonomiCaptureMetadata>(konomiValue),
            epgs: parseObject<EpgsCaptureExtension>(epgsValue),
            software: softwareBytes ? String.fromCharCode(...softwareBytes).replace(/\0+$/g, '') : null,
            dateTimeOriginal: dateBytes ? String.fromCharCode(...dateBytes).replace(/\0+$/g, '') : null,
        };
    } catch {
        return { ...EMPTY };
    }
};
