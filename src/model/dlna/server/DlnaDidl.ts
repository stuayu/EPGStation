import { escapeXmlAttribute, escapeXmlText } from './DlnaXml';

/** ライブ (タイムスタンプ付き 192 バイトの TS) の通常 res。REGZA は DLNA.ORG_PN の無い res の項目を一覧から外す (実機で確認) */
export const DLNA_LIVE_PROTOCOL_INFO =
    'http-get:*:video/vnd.dlna.mpeg-tts:DLNA.ORG_PN=MPEG_TS_JP_T;DLNA.ORG_OP=00;DLNA.ORG_CI=0;DLNA.ORG_FLAGS=01110000000000000000000000000000';

/** 録画 (192 バイトのタイムスタンプ付き TS) の通常 res。Panasonic のレコーダーと同じく DLNA.ORG_PN を付ける */
export const DLNA_RECORDED_TTS_PROTOCOL_INFO =
    'http-get:*:video/vnd.dlna.mpeg-tts:DLNA.ORG_PN=MPEG_TS_JP_T;DLNA.ORG_OP=01;DLNA.ORG_CI=0;DLNA.ORG_FLAGS=01700000000000000000000000000000';

/** ARIB STD-B10 のコンテント記述子の大分類 (Panasonic のレコーダーが upnp:genre に出す文言と同じ) */
const ARIB_GENRE_NAMES: Record<number, string> = {
    0: 'ニュース／報道',
    1: 'スポーツ',
    2: '情報／ワイドショー',
    3: 'ドラマ',
    4: '音楽',
    5: 'バラエティ',
    6: '映画',
    7: 'アニメ／特撮',
    8: 'ドキュメンタリー／教養',
    9: '劇場／公演',
    10: '趣味／教育',
    11: '福祉',
    15: 'その他',
};

/** EPGStation の channelId (ネットワーク ID × 100000 + サービス ID) から、放送の種別 (ARIB_TB / ARIB_BS / ARIB_CS) とネットワーク・サービス ID を出す */
export const broadcastOfChannelId = (
    channelId: number,
): { objectType: string; networkId: number; serviceId: number } | null => {
    if (!Number.isSafeInteger(channelId) || channelId < 100000) return null;
    const networkId = Math.floor(channelId / 100000);
    const serviceId = channelId % 100000;
    const objectType = networkId === 4 ? 'ARIB_BS' : networkId === 6 || networkId === 7 ? 'ARIB_CS' : 'ARIB_TB';
    return { objectType, networkId, serviceId };
};

export const DLNA_DIDL_HEADER =
    '<DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/" ' +
    'xmlns:dc="http://purl.org/dc/elements/1.1/" ' +
    'xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/" ' +
    'xmlns:dlna="urn:schemas-dlna-org:metadata-1-0/" ' +
    'xmlns:arib="urn:schemas-arib-or-jp:elements-1-0/" ' +
    'xmlns:regza="urn:schemas-toshiba-co-jp:regzadata-1-0">';

const DLNA_DIDL_FOOTER = '</DIDL-Lite>';

/** ContentDirectory:1 §2.5.7: absent legacy Filter means full metadata; an explicit empty filter means required only. */
export interface DlnaDidlFilter {
    includes(field: string): boolean;
}

const ALL_DIDL_FIELDS: DlnaDidlFilter = { includes: () => true };

export const parseDidlFilter = (value = '*'): DlnaDidlFilter => {
    if (value.trim() === '*') return ALL_DIDL_FIELDS;
    const requested = new Set(
        value
            .split(',')
            .map(field => field.trim())
            .filter(Boolean),
    );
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
 * ミリ秒を dc:date の日時形式 (YYYY-MM-DDTHH:MM:SS、サーバのローカル時刻) へ変換する
 * @param epochMs: number
 * @return string
 */
export const formatDlnaDateTime = (epochMs: number): string => {
    const date = new Date(epochMs);
    const pad = (value: number): string => String(value).padStart(2, '0');
    return `${formatDlnaDate(epochMs)}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
};

/**
 * 仮想カテゴリの DIDL container 要素を組み立てる。実ストレージのクラスは名乗らない。
 * @param options: コンテナの属性と表示名
 * @return string
 */
export const buildDidlContainer = (
    options: {
        id: string;
        parentId: string;
        title: string;
        childCount: number;
    },
    filter: DlnaDidlFilter = ALL_DIDL_FIELDS,
): string => {
    return (
        `<container id="${escapeXmlAttribute(options.id)}" parentID="${escapeXmlAttribute(options.parentId)}" ` +
        'restricted="1"' +
        (filter.includes('@childCount') || filter.includes('container@childCount')
            ? ` childCount="${options.childCount}"`
            : '') +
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
    /** 番組の説明・詳細 (テレビの番組詳細に出る) */
    description?: string | null;
    /** ARIB の大分類 (0〜15) */
    genre1?: number | null;
    /** EPGStation の channelId。放送の種別とネットワーク・サービス ID を出すのに使う */
    channelId?: number | null;
    albumArtUri: string | null;
    resourceUrl: string;
    mimeType: string;
    /** 通常 res の protocolInfo をそのまま指定する (省略時は mimeType から `http-get:*:{mimeType}:*`) */
    plainProtocolInfo?: string;
    /** 暗号化なしの res を出すか。省略は true (保護付きが無いときに res が 1 つも無くならないよう、呼び出し側が決める) */
    includePlain?: boolean;
    /** 保護付きの res を通常 res より先に並べる */
    dtcpFirst?: boolean;
    /** DTCP-IP の暗号化配信 res (通常 res の後ろに追加する。size は暗号化後と異なるため載せない) */
    dtcp?: { protocolInfo: string; url: string };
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
    const plainInfo = options.plainProtocolInfo ?? `http-get:*:${options.mimeType}:*`;
    const resAttributes: string[] = [`protocolInfo="${escapeXmlAttribute(plainInfo)}"`];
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
    const refId =
        options.refId === undefined || (!filter.includes('@refID') && !filter.includes('item@refID'))
            ? ''
            : ` refID="${escapeXmlAttribute(options.refId)}"`;
    let xml =
        `<item id="${escapeXmlAttribute(options.id)}" parentID="${escapeXmlAttribute(options.parentId)}" restricted="1"${refId}>` +
        `<dc:title>${escapeXmlText(options.title)}</dc:title>`;
    if (filter.includes('upnp:writeStatus')) xml += '<upnp:writeStatus>NOT_WRITABLE</upnp:writeStatus>';
    if (
        filter.includes('dc:description') &&
        options.description !== undefined &&
        options.description !== null &&
        options.description.length > 0
    ) {
        xml += `<dc:description>${escapeXmlText(options.description)}</dc:description>`;
    }
    // Panasonic のレコーダーと同じく、日付には放送開始の時刻まで載せる
    if (filter.includes('dc:date')) xml += `<dc:date>${formatDlnaDateTime(options.startAt)}</dc:date>`;
    xml += '<upnp:class>object.item.videoItem</upnp:class>';
    if (
        filter.includes('upnp:genre') &&
        options.genre1 !== undefined &&
        options.genre1 !== null &&
        ARIB_GENRE_NAMES[options.genre1] !== undefined
    ) {
        xml += `<upnp:genre>${escapeXmlText(ARIB_GENRE_NAMES[options.genre1])}</upnp:genre>`;
    }
    if (filter.includes('upnp:channelName') && options.channelName !== null && options.channelName.length > 0) {
        xml += `<upnp:channelName>${escapeXmlText(options.channelName)}</upnp:channelName>`;
    }
    if (filter.includes('upnp:albumArtURI') && options.albumArtUri !== null) {
        xml += `<upnp:albumArtURI>${escapeXmlText(options.albumArtUri)}</upnp:albumArtURI>`;
    }
    const plainXml =
        includeRes && options.includePlain !== false
            ? `<res ${resAttributes.join(' ')}>${escapeXmlText(options.resourceUrl)}</res>`
            : '';
    // 保護付きを先に並べるのは REGZA 向け (ライブと同じく先頭の res で再生される)。それ以外は従来どおり通常 res が先
    if (options.dtcpFirst !== true) xml += plainXml;
    if (includeRes && options.dtcp !== undefined) {
        const dtcpAttributes = [
            `protocolInfo="${escapeXmlAttribute(options.dtcp.protocolInfo)}"`,
            ...resAttributes.slice(1).filter(a => !a.startsWith('size=')),
        ];
        xml += `<res ${dtcpAttributes.join(' ')}>${escapeXmlText(options.dtcp.url)}</res>`;
    }
    if (options.dtcpFirst === true) xml += plainXml;
    const broadcast =
        options.channelId === undefined || options.channelId === null ? null : broadcastOfChannelId(options.channelId);
    if (broadcast !== null) {
        if (filter.includes('arib:objectType')) xml += `<arib:objectType>${broadcast.objectType}</arib:objectType>`;
        if (filter.includes('regza:network_id'))
            xml += `<regza:network_id>${broadcast.networkId.toString(16)}</regza:network_id>`;
        if (filter.includes('regza:service_id'))
            xml += `<regza:service_id>${broadcast.serviceId.toString(16)}</regza:service_id>`;
    }
    return xml + '</item>';
};

/**
 * DIDL-Lite の外枠で包む
 * @param inner: string
 * @return string
 */
export const wrapDidl = (inner: string): string => `${DLNA_DIDL_HEADER}${inner}${DLNA_DIDL_FOOTER}`;

/**
 * ライブ (放送中の番組) の item。Panasonic / REGZA のレコーダーの応答に合わせ、放送番組として扱われる属性
 * (videoBroadcast クラス、チャンネル番号、ARIB の種別) を付ける。番組情報・ロゴは映像の TS (EIT・CDT) から読み取られる。
 */
export const buildDidlBroadcast = (
    options: {
        id: string;
        parentId: string;
        title: string;
        resourceUrl: string;
        dtcp?: { protocolInfo: string; url: string };
        /** 暗号化なしの res を出すか。省略は true (保護付きが無いときに res が 1 つも無くならないよう、呼び出し側が決める) */
        includePlain?: boolean;
        /** ARIB_TB / ARIB_BS / ARIB_CS。分からなければ省略 */
        objectType?: string;
        /** 仮想チャンネル番号。分からなければ省略 */
        channelNr?: number;
        /** 放送のネットワーク ID とサービス ID。REGZA は局を識別し、自分の番組表・ロゴと結びつけるために要求する */
        networkId?: number;
        serviceId?: number;
    },
    filter: DlnaDidlFilter = ALL_DIDL_FIELDS,
): string => {
    let xml =
        `<item id="${escapeXmlAttribute(options.id)}" parentID="${escapeXmlAttribute(options.parentId)}" restricted="1">` +
        `<dc:title>${escapeXmlText(options.title)}</dc:title>`;
    if (filter.includes('upnp:writeStatus')) xml += '<upnp:writeStatus>NOT_WRITABLE</upnp:writeStatus>';
    if (options.channelNr !== undefined && filter.includes('upnp:channelID')) {
        xml += `<upnp:channelID type="DIGITAL">${options.channelNr}.0</upnp:channelID>`;
    }
    xml += '<upnp:class name="videoBroadcast">object.item.videoItem.videoBroadcast</upnp:class>';
    if (filter.includes('res') || filter.includes('res@protocolInfo')) {
        // 保護付き (DTCP-IP) を先に並べる。REGZA は放送番組の項目を、先頭の res で再生する (Panasonic / REGZA のレコーダーも保護付きだけを出す)
        if (options.dtcp !== undefined) {
            xml += `<res protocolInfo="${escapeXmlAttribute(options.dtcp.protocolInfo)}">${escapeXmlText(options.dtcp.url)}</res>`;
        }
        if (options.includePlain !== false) {
            xml += `<res protocolInfo="${escapeXmlAttribute(DLNA_LIVE_PROTOCOL_INFO)}">${escapeXmlText(options.resourceUrl)}</res>`;
        }
    }
    if (filter.includes('upnp:channelName'))
        xml += `<upnp:channelName>${escapeXmlText(options.title)}</upnp:channelName>`;
    if (options.channelNr !== undefined && filter.includes('upnp:channelNr'))
        xml += `<upnp:channelNr>${options.channelNr}</upnp:channelNr>`;
    if (options.objectType !== undefined && filter.includes('arib:objectType')) {
        xml += `<arib:objectType>${escapeXmlText(options.objectType)}</arib:objectType>`;
    }
    if (options.networkId !== undefined && filter.includes('regza:network_id'))
        xml += `<regza:network_id>${options.networkId.toString(16)}</regza:network_id>`;
    if (options.serviceId !== undefined && filter.includes('regza:service_id'))
        xml += `<regza:service_id>${options.serviceId.toString(16)}</regza:service_id>`;
    return xml + '</item>';
};
