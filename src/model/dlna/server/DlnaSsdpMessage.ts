export const SSDP_MULTICAST_ADDRESS = '239.255.255.250';
export const SSDP_PORT = 1900;
/** M-SEARCH の受け付けサイズ上限 (これを超える datagram は無視する) */
export const SSDP_MAX_DATAGRAM_BYTES = 2048;
export const SSDP_SERVER_HEADER = 'EPGStation/1.0 UPnP/1.0';
export const SSDP_ALIVE_MAX_AGE_SEC = 1800;

/** 広告する 1 件 (ST / NT と USN) */
export interface SsdpAnnouncement {
    type: string;
    usn: string;
}

/** 解析済みの M-SEARCH */
export interface SsdpSearchRequest {
    st: string;
    // 応答を散らす時間 (秒)。1〜5 に丸める。欠落・不正は 1
    mxSec: number;
}

/**
 * M-SEARCH を解析する。M-SEARCH 以外、MAN が ssdp:discover でない、ST が無い場合は null
 * @param text: string datagram の内容
 * @return SsdpSearchRequest | null
 */
export const parseSsdpSearch = (text: string): SsdpSearchRequest | null => {
    const lines = text.split(/\r?\n/);
    if (/^M-SEARCH \* HTTP\/1\.1\s*$/i.test(lines[0] ?? '') === false) return null;

    const headers: Record<string, string> = {};
    for (const line of lines.slice(1)) {
        const colon = line.indexOf(':');
        if (colon <= 0) continue;
        headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
    }

    if (headers['man']?.replace(/"/g, '') !== 'ssdp:discover') return null;
    const st = headers['st'];
    if (typeof st !== 'string' || st.length === 0) return null;

    return { st, mxSec: clampMxSeconds(headers['mx']) };
};

/**
 * MX ヘッダーを 1〜5 秒へ丸める。欠落・不正な値は 1
 * @param value: string | undefined
 * @return number
 */
export const clampMxSeconds = (value: string | undefined): number => {
    if (typeof value !== 'string' || /^[0-9]{1,3}$/.test(value) === false) return 1;
    return Math.min(5, Math.max(1, Number(value)));
};

/**
 * 機器が広告する種類の一覧 (UDN は機器ごとに固定)
 * @param udn: string "uuid:..."
 * @return SsdpAnnouncement[]
 */
export const buildSsdpAnnouncements = (udn: string): SsdpAnnouncement[] => [
    { type: 'upnp:rootdevice', usn: `${udn}::upnp:rootdevice` },
    { type: udn, usn: udn },
    { type: 'urn:schemas-upnp-org:device:MediaServer:1', usn: `${udn}::urn:schemas-upnp-org:device:MediaServer:1` },
    {
        type: 'urn:schemas-upnp-org:service:ContentDirectory:1',
        usn: `${udn}::urn:schemas-upnp-org:service:ContentDirectory:1`,
    },
    {
        type: 'urn:schemas-upnp-org:service:ConnectionManager:1',
        usn: `${udn}::urn:schemas-upnp-org:service:ConnectionManager:1`,
    },
];

/**
 * M-SEARCH の ST に対して返す広告を選ぶ。ssdp:all は全種類、それ以外は完全一致 (大文字小文字は無視)
 * @param st: string
 * @param announcements: SsdpAnnouncement[]
 * @return SsdpAnnouncement[]
 */
export const selectSsdpResponses = (st: string, announcements: SsdpAnnouncement[]): SsdpAnnouncement[] => {
    if (st === 'ssdp:all') return announcements;
    return announcements.filter(item => item.type.toLowerCase() === st.toLowerCase());
};

/**
 * 応答の datagram を組み立てる (unicast の HTTP 形式応答)
 * @param announcement: SsdpAnnouncement
 * @param location: string description.xml の URL
 * @param bootId: number
 * @param date: Date
 * @return string
 */
export const buildSsdpSearchResponse = (
    announcement: SsdpAnnouncement,
    location: string,
    bootId: number,
    date: Date,
): string => {
    return [
        'HTTP/1.1 200 OK',
        `CACHE-CONTROL: max-age=${SSDP_ALIVE_MAX_AGE_SEC}`,
        `DATE: ${date.toUTCString()}`,
        'EXT:',
        `LOCATION: ${location}`,
        `SERVER: ${SSDP_SERVER_HEADER}`,
        `ST: ${announcement.type}`,
        `USN: ${announcement.usn}`,
        `BOOTID.UPNP.ORG: ${bootId}`,
        'CONFIGID.UPNP.ORG: 1',
        '',
        '',
    ].join('\r\n');
};

/**
 * NOTIFY (alive / byebye) を組み立てる。byebye には LOCATION を入れない
 * @param announcement: SsdpAnnouncement
 * @param nts: 'ssdp:alive' | 'ssdp:byebye'
 * @param location: string | null alive のときの description.xml URL
 * @param bootId: number
 * @return string
 */
export const buildSsdpNotify = (
    announcement: SsdpAnnouncement,
    nts: 'ssdp:alive' | 'ssdp:byebye',
    location: string | null,
    bootId: number,
): string => {
    const lines = ['NOTIFY * HTTP/1.1', `HOST: ${SSDP_MULTICAST_ADDRESS}:${SSDP_PORT}`];
    if (nts === 'ssdp:alive') {
        lines.push(`CACHE-CONTROL: max-age=${SSDP_ALIVE_MAX_AGE_SEC}`);
        lines.push(`LOCATION: ${location ?? ''}`);
    }
    lines.push(
        `NT: ${announcement.type}`,
        `NTS: ${nts}`,
        `SERVER: ${SSDP_SERVER_HEADER}`,
        `USN: ${announcement.usn}`,
        `BOOTID.UPNP.ORG: ${bootId}`,
        'CONFIGID.UPNP.ORG: 1',
        '',
        '',
    );
    return lines.join('\r\n');
};
