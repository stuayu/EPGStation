import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';

export interface DownloadShareToken {
    /** URL へ一度だけ表示する値。永続化・ログ出力してはならない。 */
    value: string;
    /** DB に保存する SHA-256 hex digest。 */
    hash: string;
}

/** 256-bit の推測困難なトークンを発行し、DB 保存用 digest と組で返す。 */
export const createDownloadShareToken = (): DownloadShareToken => {
    const value = randomBytes(32).toString('base64url');
    return { value, hash: hashDownloadShareToken(value) };
};

/** 不正値は拒否し、共有トークンの SHA-256 digest を返す。 */
export const hashDownloadShareToken = (token: string): string => {
    if (!/^[A-Za-z0-9_-]{43}$/u.test(token)) throw new Error('InvalidDownloadShareToken');
    return createHash('sha256').update(token, 'ascii').digest('hex');
};

/** digest 同士を長さ検査後に定時間比較する。 */
export const verifyDownloadShareToken = (token: string, expectedHash: string): boolean => {
    if (!/^[a-f0-9]{64}$/u.test(expectedHash)) return false;
    let actualHash: string;
    try {
        actualHash = hashDownloadShareToken(token);
    } catch {
        return false;
    }
    return timingSafeEqual(Buffer.from(actualHash, 'hex'), Buffer.from(expectedHash, 'hex'));
};

/** IP アドレスを正規化する。IPv4-mapped IPv6 は IPv4 と同一視し、不正値は null。 */
export const normalizeDownloadShareIp = (value: string): string | null => {
    if (typeof value !== 'string' || value.length === 0 || value.includes('%')) return null;
    if (isIP(value) === 4)
        return value
            .split('.')
            .map(part => String(Number(part)))
            .join('.');
    if (isIP(value) !== 6) return null;

    // WHATWG URL は埋め込み IPv4 を含む有効な IPv6 も同じ形式に正規化する。
    const normalized = new URL(`http://[${value}]/`).hostname.slice(1, -1);
    const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/u.exec(normalized);
    if (mapped !== null) {
        const high = Number.parseInt(mapped[1], 16);
        const low = Number.parseInt(mapped[2], 16);
        return [high >> 8, high & 255, low >> 8, low & 255].join('.');
    }
    return normalized;
};

/**
 * 既定は TCP socket peer のみを採用する。明示的に信頼した proxy の場合だけ
 * Cloudflare-Connecting-IP を単一の有効 IP として受け入れる。不正ヘッダーは fail closed。
 */
export const resolveDownloadShareClientIp = (
    socketAddress: string | undefined,
    cloudflareConnectingIp: string | string[] | undefined,
    trustedProxy: boolean,
): string | null => {
    if (trustedProxy === true && typeof cloudflareConnectingIp !== 'undefined') {
        if (typeof cloudflareConnectingIp !== 'string' || cloudflareConnectingIp.includes(',')) return null;
        return normalizeDownloadShareIp(cloudflareConnectingIp.trim());
    }
    return typeof socketAddress === 'string' ? normalizeDownloadShareIp(socketAddress) : null;
};
