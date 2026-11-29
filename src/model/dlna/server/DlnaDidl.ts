import { escapeXmlAttribute, escapeXmlText } from './DlnaXml';

export const DLNA_DIDL_HEADER =
    '<DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/" ' +
    'xmlns:dc="http://purl.org/dc/elements/1.1/" ' +
    'xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/" ' +
    'xmlns:dlna="urn:schemas-dlna-org:metadata-1-0/">';

const DLNA_DIDL_FOOTER = '</DIDL-Lite>';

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
 * DIDL の container 要素を組み立てる
 * @param options: コンテナの属性と表示名
 * @return string
 */
export const buildDidlContainer = (options: {
    id: string;
    parentId: string;
    title: string;
    childCount: number;
}): string => {
    return (
        `<container id="${escapeXmlAttribute(options.id)}" parentID="${escapeXmlAttribute(options.parentId)}" ` +
        `restricted="1" childCount="${options.childCount}">` +
        `<dc:title>${escapeXmlText(options.title)}</dc:title>` +
        '<upnp:class>object.container.storageFolder</upnp:class>' +
        '</container>'
    );
};

/** item の表示情報 (録画 1 件) */
export interface DlnaDidlItemOptions {
    id: string;
    parentId: string;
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
export const buildDidlItem = (options: DlnaDidlItemOptions): string => {
    const resAttributes: string[] = [
        `protocolInfo="http-get:*:${escapeXmlAttribute(options.mimeType)}:*"`,
        `size="${options.size}"`,
        `duration="${formatDlnaDuration(options.durationMs)}"`,
    ];
    if (options.width !== null && options.height !== null) {
        resAttributes.push(`resolution="${options.width}x${options.height}"`);
    }

    let xml =
        `<item id="${escapeXmlAttribute(options.id)}" parentID="${escapeXmlAttribute(options.parentId)}" restricted="1">` +
        `<dc:title>${escapeXmlText(options.title)}</dc:title>` +
        `<dc:date>${formatDlnaDate(options.startAt)}</dc:date>` +
        '<upnp:class>object.item.videoItem</upnp:class>';
    if (options.channelName !== null && options.channelName.length > 0) {
        xml += `<upnp:channelName>${escapeXmlText(options.channelName)}</upnp:channelName>`;
    }
    if (options.albumArtUri !== null) {
        xml += `<upnp:albumArtURI>${escapeXmlText(options.albumArtUri)}</upnp:albumArtURI>`;
    }
    xml += `<res ${resAttributes.join(' ')}>${escapeXmlText(options.resourceUrl)}</res>`;
    xml += '</item>';
    return xml;
};

/**
 * DIDL-Lite の外枠で包む
 * @param inner: string
 * @return string
 */
export const wrapDidl = (inner: string): string => `${DLNA_DIDL_HEADER}${inner}${DLNA_DIDL_FOOTER}`;
