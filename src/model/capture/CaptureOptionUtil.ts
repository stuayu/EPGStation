import * as apid from '../../../api';
import Capture from '../../db/entities/Capture';
import { CaptureSearchCondition } from '../db/ICaptureDB';

/**
 * キャプチャ API の入力正規化と、DB の行から API の応答への変換。純粋関数
 */
export const CAPTURE_TAG_MAX_COUNT = 30;
export const CAPTURE_TAG_MAX_LENGTH = 64;
export const CAPTURE_CAPTION_TEXT_MAX_LENGTH = 10000;
export const CAPTURE_LIST_DEFAULT_LIMIT = 50;
export const CAPTURE_LIST_MAX_LIMIT = 100;

/**
 * タグを正規化する (前後の空白を除き、空を捨て、重複を除く)。上限を超えたら例外
 * @param tags: string[]
 * @return string[]
 */
export const normalizeCaptureTags = (tags: string[]): string[] => {
    const result: string[] = [];
    for (const raw of tags) {
        const tag = raw.trim();
        if (tag.length === 0) continue;
        if (tag.length > CAPTURE_TAG_MAX_LENGTH) throw new Error('CaptureTagTooLong');
        if (result.includes(tag) === false) result.push(tag);
    }
    if (result.length > CAPTURE_TAG_MAX_COUNT) throw new Error('CaptureTagTooMany');

    return result;
};

/**
 * 字幕テキストを正規化する。空は null、上限超過は例外
 * @param value: string | null
 * @return string | null
 */
export const normalizeCaptionText = (value: string | null | undefined): string | null => {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    if (trimmed.length === 0) return null;
    if (trimmed.length > CAPTURE_CAPTION_TEXT_MAX_LENGTH) throw new Error('CaptureCaptionTextTooLong');

    return trimmed;
};

const trimToUndefined = (value: string | undefined): string | undefined => {
    if (typeof value !== 'string') return undefined;
    const trimmed = value.trim();

    return trimmed.length === 0 ? undefined : trimmed;
};

const toInteger = (value: number | undefined): number | undefined => {
    return typeof value === 'number' && Number.isFinite(value) === true ? Math.trunc(value) : undefined;
};

/**
 * 一覧の検索オプションを DB 用の条件へ直す。範囲外の件数やページは丸める
 * @param option: apid.CaptureListOption
 * @return CaptureSearchCondition
 */
export const normalizeCaptureSearchCondition = (option: apid.CaptureListOption): CaptureSearchCondition => {
    const limit = toInteger(option.limit) ?? CAPTURE_LIST_DEFAULT_LIMIT;
    const offset = toInteger(option.offset) ?? 0;

    return {
        title: trimToUndefined(option.title),
        titleExact: typeof option.titleExact === 'string' ? option.titleExact : undefined,
        seriesTitle: trimToUndefined(option.seriesTitle),
        seriesTitleExact: typeof option.seriesTitleExact === 'string' ? option.seriesTitleExact : undefined,
        episodeNumber: toInteger(option.episodeNumber),
        channelName: trimToUndefined(option.channelName),
        captionText: trimToUndefined(option.captionText),
        tag: trimToUndefined(option.tag),
        favorite: typeof option.favorite === 'boolean' ? option.favorite : undefined,
        capturedFrom: toInteger(option.capturedFrom),
        capturedTo: toInteger(option.capturedTo),
        broadcastFrom: toInteger(option.broadcastFrom),
        broadcastTo: toInteger(option.broadcastTo),
        sort: option.sort ?? 'capturedAt',
        order: option.order === 'asc' ? 'asc' : 'desc',
        offset: Math.max(0, offset),
        limit: Math.min(CAPTURE_LIST_MAX_LIMIT, Math.max(1, limit)),
    };
};

// sqlite / mysql の boolean 列は true / false とは限らない (1 / 0 のまま返ることがある)
const toBoolean = (value: unknown): boolean => value === true || value === 1 || value === '1';

/**
 * DB の行を API の応答へ変換する。bigint 列は mysql だと文字列で返るため数値へ揃える
 * @param capture: Capture
 * @param tags: string[]
 * @return apid.CaptureItem
 */
export const toCaptureItem = (capture: Capture, tags: string[]): apid.CaptureItem => {
    return {
        id: capture.id,
        sha256: capture.sha256,
        mimeType: capture.mimeType === 'image/png' ? 'image/png' : 'image/jpeg',
        width: capture.width,
        height: capture.height,
        size: Number(capture.size),
        capturedAt: Number(capture.capturedAt),
        broadcastAt: capture.broadcastAt === null ? null : Number(capture.broadcastAt),
        networkId: capture.networkId,
        serviceId: capture.serviceId,
        eventId: capture.eventId,
        channelName: capture.channelName,
        title: capture.title,
        episodeTitle: capture.episodeTitle,
        seriesTitle: capture.seriesTitle,
        episodeNumber: capture.episodeNumber,
        recordedId: capture.recordedId,
        videoFileId: capture.videoFileId,
        playbackPosition: capture.playbackPosition === null ? null : Number(capture.playbackPosition),
        isCaptionComposited: toBoolean(capture.isCaptionComposited),
        isCommentComposited: toBoolean(capture.isCommentComposited),
        isSuperimposeComposited: toBoolean(capture.isSuperimposeComposited),
        captionText: capture.captionText,
        favorite: toBoolean(capture.favorite),
        tags: tags,
        source: capture.source,
        createdAt: Number(capture.createdAt),
    };
};

/**
 * 所有者の判定。認証無効・匿名時は両方 null の共有枠として一致させる
 * @param ownerUserId: number | null
 * @param requestUserId: number | null
 * @return boolean
 */
export const isCaptureOwnedBy = (ownerUserId: number | null, requestUserId: number | null): boolean => {
    return ownerUserId === requestUserId;
};
