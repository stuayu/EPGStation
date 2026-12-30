import { escapeXmlAttribute, escapeXmlText } from './DlnaXml';

export const DLNA_DIDL_HEADER =
    '<DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/" ' +
    'xmlns:dc="http://purl.org/dc/elements/1.1/" ' +
    'xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/" ' +
    'xmlns:dlna="urn:schemas-dlna-org:metadata-1-0/">';

const DLNA_DIDL_FOOTER = '</DIDL-Lite>';

/** ContentDirectory:1 §2.5.7: absent legacy Filter means full metadata; an explicit empty filter means required only. */
export interface DlnaDidlFilter {
    includes(field: string): boolean;
}

const ALL_DIDL_FIELDS: DlnaDidlFilter = { includes: () => true };

export const parseDidlFilter = (value = '*'): DlnaDidlFilter => {
    if (value.trim() === '*') return ALL_DIDL_FIELDS;
    const requested = new Set(value.split(',').map(field => field.trim()).filter(Boolean));
    return { includes: field => requested.has(field) };
};

/**
 * ミリ秒を DIDL の duration 形式 (H:MM:SS) へ変換する。負の値は 0 とみなす
 * @param durationMs: number
 * @return string
 */
export const formatDlnaDuration = (durationMs: number): string => {
    const totalSeconds = Math.max(0, Math.floor(durationMs / 1000));
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    const pad = (value: number): string => String(value).padStart(2, '0');
    return `${hours}:${pad(minutes)}:${pad(seconds)}`;
};

/**
 * ミリ秒を dc:date の形式 (YYYY-MM-DD、サーバのローカル時刻) へ変換する
 * @param epochMs: number
 * @return string
 */
export const formatDlnaDate = (epochMs: number): string => {
    const date = new Date(epochMs);
    const pad = (value: number): string => String(value).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};

/**
 * 仮想カテゴリの DIDL container 要素を組み立てる。実ストレージのクラスは名乗らない。
 * @param options: コンテナの属性と表示名
 * @return string
 */
export const buildDidlContainer = (options: {
    id: string;
    parentId: string;
    title: string;
    childCount: number;
}, filter: DlnaDidlFilter = ALL_DIDL_FIELDS): string => {
    return (
        `<container id="${escapeXmlAttribute(options.id)}" parentID="${escapeXmlAttribute(options.parentId)}" ` +
        'restricted="1"' +
        (filter.includes('@childCount') || filter.includes('container@childCount') ? ` childCount="${options.childCount}"` : '') +
        '>' +
        `<dc:title>${escapeXmlText(options.title)}</dc:title>` +
        '<upnp:class>object.container</upnp:class>' +
        '</container>'
    );
};

/** item の表示情報 (録画 1 件) */
export interface DlnaDidlItemOptions {
    id: string;
    parentId: string;
    refId?: string;
    title: string;
    startAt: number;
    channelName: string | null;
    albumArtUri: string | null;
    resourceUrl: string;
    mimeType: string;
    size: number;
    durationMs: number;
    width: number | null;
    height: number | null;
}

/**
 * DIDL の item 要素 (録画 1 件) を組み立てる。res の protocolInfo は DLNA.ORG_PN を付けない
 * @param options: DlnaDidlItemOptions
 * @return string
 */
export const buildDidlItem = (options: DlnaDidlItemOptions, filter: DlnaDidlFilter = ALL_DIDL_FIELDS): string => {
    const resAttributes: string[] = [`protocolInfo="http-get:*:${escapeXmlAttribute(options.mimeType)}:*"`];
    if (filter.includes('res@size')) {
        resAttributes.push(`size="${options.size}"`);
    }
    if (filter.includes('res@duration')) {
        resAttributes.push(`duration="${formatDlnaDuration(options.durationMs)}"`);
    }
    if (filter.includes('res@resolution') && options.width !== null && options.height !== null) {
        resAttributes.push(`resolution="${options.width}x${options.height}"`);
    }
    const includeRes = filter.includes('res') || filter.includes('res@protocolInfo') || resAttributes.length > 1;
    const refId = options.refId === undefined || (!filter.includes('@refID') && !filter.includes('item@refID'))
        ? ''
        : ` refID="${escapeXmlAttribute(options.refId)}"`;
    let xml =
        `<item id="${escapeXmlAttribute(options.id)}" parentID="${escapeXmlAttribute(options.parentId)}" restricted="1"${refId}>` +
        `<dc:title>${escapeXmlText(options.title)}</dc:title>`;
    if (filter.includes('dc:date')) xml += `<dc:date>${formatDlnaDate(options.startAt)}</dc:date>`;
    xml += '<upnp:class>object.item.videoItem</upnp:class>';
    if (filter.includes('upnp:channelName') && options.channelName !== null && options.channelName.length > 0) {
        xml += `<upnp:channelName>${escapeXmlText(options.channelName)}</upnp:channelName>`;
    }
    if (filter.includes('upnp:albumArtURI') && options.albumArtUri !== null) {
        xml += `<upnp:albumArtURI>${escapeXmlText(options.albumArtUri)}</upnp:albumArtURI>`;
    }
    if (includeRes) xml += `<res ${resAttributes.join(' ')}>${escapeXmlText(options.resourceUrl)}</res>`;
    return xml + '</item>';
};

/**
 * DIDL-Lite の外枠で包む
 * @param inner: string
 * @return string
 */
export const wrapDidl = (inner: string): string => `${DLNA_DIDL_HEADER}${inner}${DLNA_DIDL_FOOTER}`;

/** Older file-oriented DLNA renderers can list the generic video class. Live has no duration or size. */
export const buildDidlBroadcast = (
    options: { id: string; parentId: string; title: string; resourceUrl: string },
    filter: DlnaDidlFilter = ALL_DIDL_FIELDS,
): string =>
    `<item id="${escapeXmlAttribute(options.id)}" parentID="${escapeXmlAttribute(options.parentId)}" restricted="1">` +
    `<dc:title>${escapeXmlText(options.title)}</dc:title>` +
    '<upnp:class>object.item.videoItem</upnp:class>' +
    (filter.includes('upnp:channelName') ? `<upnp:channelName>${escapeXmlText(options.title)}</upnp:channelName>` : '') +
    (filter.includes('res') || filter.includes('res@protocolInfo')
        ? `<res protocolInfo="http-get:*:video/mpeg:*">${escapeXmlText(options.resourceUrl)}</res>`
        : '') +
    '</item>';
