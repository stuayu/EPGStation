/** os.networkInterfaces() の 1 件分 (テストでは差し替えて使う) */
export interface DlnaNetworkInterfaceInfo {
    address: string;
    netmask: string;
    family: string | number;
    internal: boolean;
    name?: string;
}

/** 待ち受けに使う IPv4 と、そのサブネット判定に使うネットマスク (不明なら null) */
export interface DlnaServedAddress {
    address: string;
    netmask: string | null;
}

const IPV4_PATTERN = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

/**
 * IPv4 の文字列を 32bit の数値へ変換する。不正な形式は null
 * @param ip: string
 * @return number | null
 */
export const ipv4ToInt = (ip: string): number | null => {
    const match = IPV4_PATTERN.exec(ip);
    if (match === null) return null;
    const octets = match.slice(1).map(Number);
    if (octets.some(octet => octet > 255)) return null;
    return ((octets[0] << 24) | (octets[1] << 16) | (octets[2] << 8) | octets[3]) >>> 0;
};

/**
 * ネットマスクの 1 の個数 (プレフィックス長) を返す。不正なマスクは null
 * @param netmask: string
 * @return number | null
 */
export const netmaskPrefixLength = (netmask: string): number | null => {
    const value = ipv4ToInt(netmask);
    if (value === null) return null;
    // 連続した 1 の並びだけを許す (例: 255.255.255.0)
    const inverted = ~value >>> 0;
    if ((inverted & (inverted + 1)) >>> 0 !== 0) return null;
    let count = 0;
    for (let bit = 31; bit >= 0 && ((value >>> bit) & 1) === 1; bit--) count++;
    return count;
};

/**
 * 私的利用の IPv4 (10/8, 172.16/12, 192.168/16) かどうか
 * @param ip: string
 * @return boolean
 */
export const isPrivateIpv4 = (ip: string): boolean => {
    const value = ipv4ToInt(ip);
    if (value === null) return false;
    const first = value >>> 24;
    const second = (value >>> 16) & 0xff;
    if (first === 10) return true;
    if (first === 172 && second >= 16 && second <= 31) return true;
    return first === 192 && second === 168;
};

const isIpv4Family = (family: string | number): boolean => family === 'IPv4' || family === 4;

// 自動選択では物理 LAN と判断できる OS の一般的な名前のみを利用する。
const KNOWN_LAN =
    /^(?:en[opxs]?\d[\w.-]*|eth\d+|em\d+|wl(?:an|p)\d[\w.-]*|ethernet(?: \d+)?|wi-fi(?: \d+)?|イーサネット(?: \d+)?|ローカル エリア接続(?: \d+)?)$/i;
const VIRTUAL =
    /(?:tailscale|wireguard|wintun|vpn|hyper-v|vethernet|virtual|utun|tap|tunnel|docker|veth|vmnet|bridge|awdl|llw|zerotier|vbox)/i;

const isPrivateSubnetHost = (address: string, netmask: string): boolean => {
    if (!isPrivateIpv4(address)) return false;
    const own = ipv4ToInt(address);
    const prefix = netmaskPrefixLength(netmask);
    if (own === null || prefix === null || prefix > 30) return false;
    const first = own >>> 24;
    const required = first === 10 ? 8 : first === 172 ? 12 : 16;
    if (prefix < required) return false;
    const hostMask = 0xffffffff >>> prefix;
    const host = own & hostMask;
    return host !== 0 && host !== hostMask;
};

/** 選択された宅内 IPv4 一つだけ。自動選択は候補を一意に決められない場合は失敗する。 */
export const selectServedAddresses = (
    interfaces: DlnaNetworkInterfaceInfo[],
    configured: string | null,
): DlnaServedAddress[] => {
    // 明示した loopback はローカル単体利用・試験のみ。自動選択しない。
    if (configured === '127.0.0.1') {
        const local = interfaces.find(
            item => item.internal && isIpv4Family(item.family) && item.address === configured,
        );
        return local === undefined ? [] : [{ address: local.address, netmask: local.netmask }];
    }
    const eligible = interfaces.filter(
        item =>
            isIpv4Family(item.family) &&
            !item.internal &&
            !VIRTUAL.test(item.name ?? '') &&
            isPrivateSubnetHost(item.address, item.netmask) &&
            (configured !== null ? item.address === configured : KNOWN_LAN.test(item.name ?? '')),
    );
    if (eligible.length !== 1) return [];
    return [{ address: eligible[0].address, netmask: eligible[0].netmask }];
};

/** TCP の真の送信元が宅内の同一サブネットか。転送ヘッダーは判定に使わない。 */
export const isDlnaPeer = (peer: string | undefined, own: DlnaServedAddress): boolean => {
    if (peer === undefined || own.netmask === null) return false;
    const address = peer.startsWith('::ffff:') ? peer.slice(7) : peer;
    if (own.address === '127.0.0.1') return address === own.address;
    return (
        isPrivateSubnetHost(address, own.netmask) &&
        isPrivateSubnetHost(own.address, own.netmask) &&
        pickLocationAddress(address, [own]) === own.address
    );
};

/**
 * 送信元 IP と同じサブネットに属する自分の待受アドレスを選ぶ (LOCATION に入れる値)。
 * 複数該当する場合は最長一致 (プレフィックス長が最大のもの) を採る。該当が無ければ null
 * @param senderIp: string
 * @param served: DlnaServedAddress[]
 * @return string | null
 */
export const pickLocationAddress = (senderIp: string, served: DlnaServedAddress[]): string | null => {
    const sender = ipv4ToInt(senderIp);
    if (sender === null || !isPrivateIpv4(senderIp)) return null;

    let best: { address: string; prefix: number } | null = null;
    for (const item of served) {
        if (item.netmask === null) continue;
        const prefix = netmaskPrefixLength(item.netmask);
        const own = ipv4ToInt(item.address);
        if (
            prefix === null ||
            own === null ||
            !isPrivateSubnetHost(item.address, item.netmask) ||
            !isPrivateSubnetHost(senderIp, item.netmask)
        )
            continue;
        const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
        if ((sender & mask) >>> 0 !== (own & mask) >>> 0) continue;
        if (best === null || prefix > best.prefix) best = { address: item.address, prefix };
    }

    return best === null ? null : best.address;
};
