import { readCaptureExif } from '../../util/CaptureExifUtil';
import { CaptureSourceType } from '../../db/entities/Capture';

/**
 * EXIF (KonomiTV 互換 XPComment / EPGS1 拡張) を DB の列へ写す。純粋関数。
 * KonomiTV の欠損 sentinel (network_id -1 / 2000-01-01T00:00:00+09:00 / 放送休止) は値なしとして扱う。
 */

export type CaptureExifResult = ReturnType<typeof readCaptureExif>;

export interface CaptureMetadataFields {
    capturedAt: number;
    broadcastAt: number | null;
    networkId: number | null;
    serviceId: number | null;
    eventId: number | null;
    channelName: string | null;
    title: string | null;
    episodeTitle: string | null;
    seriesTitle: string | null;
    episodeNumber: number | null;
    playbackPosition: number | null;
    isCaptionComposited: boolean;
    isCommentComposited: boolean;
    isSuperimposeComposited: boolean;
    source: CaptureSourceType;
}

// KonomiTV が未取得の番組情報に入れる時刻
const SENTINEL_TIME_MS = Date.parse('2000-01-01T00:00:00+09:00');

const parseIsoMs = (value: unknown): number | null => {
    if (typeof value !== 'string' || value.length === 0) return null;
    const ms = Date.parse(value);
    if (Number.isNaN(ms) === true || ms === SENTINEL_TIME_MS) return null;

    return ms;
};

// EXIF の DateTimeOriginal は JST の `YYYY:MM:DD HH:mm:ss` (タイムゾーン無し)
const parseExifDateMs = (value: string | null): number | null => {
    if (value === null) return null;
    const match = /^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})$/u.exec(value.trim());
    if (match === null) return null;
    const [, y, mo, d, h, mi, s] = match;
    const ms = Date.parse(`${y}-${mo}-${d}T${h}:${mi}:${s}+09:00`);

    return Number.isNaN(ms) === true ? null : ms;
};

const toNonNegativeInt = (value: unknown): number | null => {
    return typeof value === 'number' && Number.isInteger(value) === true && value >= 0 ? value : null;
};

const toNonEmptyString = (value: unknown): string | null => {
    return typeof value === 'string' && value.trim().length > 0 ? value : null;
};

// 作成元の判定。KonomiTV 生成物は Software で、EPGStation 生成物は EPGS1 拡張か Software で見分ける
const resolveSource = (software: string, hasKonomi: boolean, hasEpgs: boolean): CaptureSourceType => {
    if (/^KonomiTV/iu.test(software)) return 'konomitv';
    if (hasEpgs || (hasKonomi && /^EPGStation/iu.test(software))) return 'epgstation';

    return 'import';
};

/**
 * EXIF の読み取り結果から DB 登録用の値を作る
 * @param exif: readCaptureExif() の戻り値
 * @param fallbackCapturedAt: number 撮影日時が EXIF から取れないときの値 (UNIX ms)
 * @return CaptureMetadataFields
 */
export const mapCaptureMetadata = (exif: CaptureExifResult, fallbackCapturedAt: number): CaptureMetadataFields => {
    const konomi = exif.konomi;
    const epgs = exif.epgs;
    // 旧 KonomiTV は captured_at を capture_time と書いていた
    const konomiLoose = konomi as unknown as Record<string, unknown> | null;
    const konomiCapturedAt = parseIsoMs(konomi?.captured_at) ?? parseIsoMs(konomiLoose?.capture_time);
    const capturedAt = konomiCapturedAt ?? parseExifDateMs(exif.dateTimeOriginal) ?? fallbackCapturedAt;

    const konomiStartAt = parseIsoMs(konomi?.start_time);
    const broadcastAt = konomiStartAt ?? parseIsoMs(epgs?.broadcast_time);

    // network_id が -1 のものは番組情報が無い撮影 (放送休止など)
    const hasProgramIds = konomi !== null && typeof konomi.network_id === 'number' && konomi.network_id >= 0;
    const networkId = hasProgramIds ? konomi.network_id : null;
    const serviceId = hasProgramIds ? toNonNegativeInt(konomi?.service_id) : null;
    const eventId = hasProgramIds ? toNonNegativeInt(konomi?.event_id) : null;

    const software = exif.software ?? '';
    const isKonomiSoftware = /^KonomiTV/iu.test(software);
    const source: CaptureSourceType = resolveSource(software, konomi !== null, epgs !== null);

    // 録画の再生位置。KonomiTV の旧形式は欠けていることがあるため、撮影時刻と開始時刻の差で補う
    let playbackPosition: number | null = null;
    if (
        konomi !== null &&
        typeof konomi.captured_playback_position === 'number' &&
        Number.isFinite(konomi.captured_playback_position) === true
    ) {
        playbackPosition = konomi.captured_playback_position >= 0 ? konomi.captured_playback_position : null;
    } else if (
        isKonomiSoftware &&
        konomiCapturedAt !== null &&
        konomiStartAt !== null &&
        konomiCapturedAt >= konomiStartAt
    ) {
        playbackPosition = (konomiCapturedAt - konomiStartAt) / 1000;
    }

    const unknownProgram = konomi !== null && konomi.network_id === -1;

    return {
        capturedAt,
        broadcastAt,
        networkId,
        serviceId,
        eventId,
        channelName: toNonEmptyString(epgs?.channel_name),
        title: unknownProgram ? null : toNonEmptyString(konomi?.title),
        episodeTitle: toNonEmptyString(epgs?.episode_title),
        seriesTitle: toNonEmptyString(epgs?.series_title),
        episodeNumber: toNonNegativeInt(epgs?.episode_number),
        playbackPosition,
        isCaptionComposited: konomi?.is_caption_composited === true,
        isCommentComposited: konomi?.is_comment_composited === true,
        isSuperimposeComposited: epgs?.is_superimpose_composited === true,
        source,
    };
};
