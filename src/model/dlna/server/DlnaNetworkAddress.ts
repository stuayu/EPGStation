/** os.networkInterfaces() の 1 件分 (テストでは差し替えて使う) */
export interface DlnaNetworkInterfaceInfo {
    address: string;
    netmask: string;
    family: string | number;
    internal: boolean;
}

/** 待ち受けに使う IPv4 と、そのサブネット判定に使うネットマスク (不明なら null) */
export interface DlnaServedAddress {
    address: string;
    netmask: string | null;
}

/** 全アドレスで待ち受ける指定 */
export const DLNA_ANY_ADDRESS = '0.0.0.0';

/**
 * Host ヘッダーが IPv4 の直書き (ポートは任意) か。
 * DNS rebinding にはホスト名が要るため、0.0.0.0 で待ち受けるときは IPv4 の直書きだけを受け付ける
 * (Docker のポート転送では、待受アドレスとも待受ポートとも一致しない Host が届く)
 * @param host: string
 * @return boolean
 */
export const isIpv4Host = (host: string): boolean => {
    const match = /^([0-9.]+)(?::(\d{1,5}))?$/.exec(host);
    if (match === null || ipv4ToInt(match[1]) === null) return false;

    return match[2] === undefined || (Number(match[2]) >= 1 && Number(match[2]) <= 65535);
};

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

/**
 * 待受に指定できる IPv4 か (0.0.0.0/8・マルチキャスト以上を除く)
 * @param ip: string
 * @return boolean
 */
export const isServableIpv4 = (ip: string): boolean => {
    const value = ipv4ToInt(ip);
    if (value === null) return false;
    const first = value >>> 24;

    return first >= 1 && first <= 223;
};

const isIpv4Family = (family: string | number): boolean => family === 'IPv4' || family === 4;

/**
 * 待ち受けるアドレスを決める。
 * - configured が null: 非ループバックのプライベート IPv4 すべて
 * - configured がある: その IPv4 だけ (OS に無ければ netmask 不明のまま返し、待受失敗としてログに残す)
 * @param interfaces: DlnaNetworkInterfaceInfo[] os.networkInterfaces() の平坦化
 * @param configured: string | null
 * @return DlnaServedAddress[]
 */
export const selectServedAddresses = (
    interfaces: DlnaNetworkInterfaceInfo[],
    configured: string | null,
): DlnaServedAddress[] => {
    const ipv4 = interfaces.filter(item => isIpv4Family(item.family));
    const result: DlnaServedAddress[] = [];
    const seen = new Set<string>();

    if (configured !== null) {
        // 0.0.0.0 は HTTP の待受にだけ使い、告知 (LOCATION) には実際の LAN 側アドレスを使う
        if (configured === DLNA_ANY_ADDRESS) return selectServedAddresses(interfaces, null);
        if (isServableIpv4(configured) === false) return result;
        const found = ipv4.find(item => item.address === configured);
        result.push({ address: configured, netmask: found?.netmask ?? null });
        return result;
    }

    for (const item of ipv4) {
        if (item.internal || isPrivateIpv4(item.address) === false) continue;
        if (seen.has(item.address)) continue;
        seen.add(item.address);
        result.push({ address: item.address, netmask: item.netmask });
    }

    return result;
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
    if (sender === null) return null;

    let best: { address: string; prefix: number } | null = null;
    for (const item of served) {
        if (item.netmask === null) continue;
        const prefix = netmaskPrefixLength(item.netmask);
        const own = ipv4ToInt(item.address);
        if (prefix === null || own === null) continue;
        const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
        if ((sender & mask) >>> 0 !== (own & mask) >>> 0) continue;
        if (best === null || prefix > best.prefix) best = { address: item.address, prefix };
    }

    return best === null ? null : best.address;
};
