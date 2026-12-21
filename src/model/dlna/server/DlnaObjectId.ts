/** ContentDirectory のオブジェクト ID の解釈結果 */
export type DlnaObject =
    | { kind: 'root' }
    | { kind: 'diag' }
    | { kind: 'live' }
    | { kind: 'recorded' }
    | { kind: 'recorded-regions' }
    | { kind: 'live-type'; group: string }
    | { kind: 'live-region'; region: string }
    | { kind: 'live-item'; channelId: number }
    | { kind: 'recorded-region'; region: string }
    | { kind: 'recorded-region-channel'; region: string; channelId: number }
    | { kind: 'recorded-region-item'; region: string; channelId: number; videoFileId: number }
    | { kind: 'all' }
    | { kind: 'series' }
    | { kind: 'channel' }
    | { kind: 'series-items'; seriesId: number }
    | { kind: 'channel-items'; channelId: number }
    | { kind: 'item'; videoFileId: number };

const POSITIVE_INTEGER_PATTERN = /^[1-9][0-9]{0,15}$/;

/**
 * 数字だけの正の整数を number にする。不正なら null
 * @param text: string
 * @return number | null
 */
const parsePositiveInteger = (text: string): number | null => {
    if (POSITIVE_INTEGER_PATTERN.test(text) === false) return null;
    const value = Number(text);
    return Number.isSafeInteger(value) ? value : null;
};

/**
 * ObjectID を解釈する。書式: "0" (ルート) / "all" / "series" / "channel" /
 * "series-<seriesId>" / "channel-<channelId>" / 数字だけの videoFileId (項目)。
 * 存在の確認は呼び出し側で行う。書式が不正なら null
 * @param objectId: string
 * @return DlnaObject | null
 */
export const parseDlnaObjectId = (objectId: string): DlnaObject | null => {
    if (objectId === '0') return { kind: 'root' };
    if (objectId === 'live') return { kind: 'live' };
    if (objectId === 'diag') return { kind: 'diag' };
    if (objectId === 'recorded') return { kind: 'recorded' };
    if (objectId === 'recorded-regions') return { kind: 'recorded-regions' };
    const liveType = /^live-type-(gr|bs|cs|sky|other)$/.exec(objectId);
    if (liveType !== null) return { kind: 'live-type', group: liveType[1] };
    const liveRegion = /^live-region-([a-z_]{1,32})$/.exec(objectId);
    if (liveRegion !== null) return { kind: 'live-region', region: liveRegion[1] };
    const liveItem = /^live-item-([0-9]{1,16})$/.exec(objectId);
    if (liveItem !== null) {
        const channelId = parsePositiveInteger(liveItem[1]);
        return channelId === null ? null : { kind: 'live-item', channelId };
    }
    const recordedItem = /^recorded-region-item-([a-z_]{1,32})-([0-9]{1,16})-([0-9]{1,16})$/.exec(objectId);
    if (recordedItem !== null) {
        const channelId = parsePositiveInteger(recordedItem[2]);
        const videoFileId = parsePositiveInteger(recordedItem[3]);
        return channelId === null || videoFileId === null
            ? null
            : { kind: 'recorded-region-item', region: recordedItem[1], channelId, videoFileId };
    }
    const recordedChannel = /^recorded-region-channel-([a-z_]{1,32})-([0-9]{1,16})$/.exec(objectId);
    if (recordedChannel !== null) {
        const channelId = parsePositiveInteger(recordedChannel[2]);
        return channelId === null ? null : { kind: 'recorded-region-channel', region: recordedChannel[1], channelId };
    }
    const recordedRegion = /^recorded-region-([a-z_]{1,32})$/.exec(objectId);
    if (recordedRegion !== null) return { kind: 'recorded-region', region: recordedRegion[1] };
    if (objectId === 'all') return { kind: 'all' };
    if (objectId === 'series') return { kind: 'series' };
    if (objectId === 'channel') return { kind: 'channel' };

    if (objectId.startsWith('series-')) {
        const seriesId = parsePositiveInteger(objectId.slice('series-'.length));
        return seriesId === null ? null : { kind: 'series-items', seriesId };
    }
    if (objectId.startsWith('channel-')) {
        const channelId = parsePositiveInteger(objectId.slice('channel-'.length));
        return channelId === null ? null : { kind: 'channel-items', channelId };
    }

    const videoFileId = parsePositiveInteger(objectId);
    return videoFileId === null ? null : { kind: 'item', videoFileId };
};

/**
 * 項目 (VideoFile) の ObjectID を作る
 * @param videoFileId: number
 * @return string
 */
export const formatItemObjectId = (videoFileId: number): string => String(videoFileId);

/**
 * シリーズ別フォルダの ObjectID を作る
 * @param seriesId: number
 * @return string
 */
export const formatSeriesObjectId = (seriesId: number): string => `series-${seriesId}`;

/**
 * 局別フォルダの ObjectID を作る
 * @param channelId: number
 * @return string
 */
export const formatChannelObjectId = (channelId: number): string => `channel-${channelId}`;
