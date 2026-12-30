// 番組サムネイル取得 (program-thumbnail エンドポイント) の純粋な部分。
// しょぼいカレンダーへの問い合わせ形式は既存の SyobocalProgramLookup と揃える。

export interface SyobocalDayRange {
    from: string;
    to: string;
}

/**
 * 放送日 (日本時間で 5 時切り) の Range 形式 (YYYYMMDD_HHMMSS) を返す。
 * SyobocalProgramLookup.dayRange と同じ計算。
 */
export function syobocalBroadcastDayRange(startAt: number): SyobocalDayRange {
    const jst = new Date(startAt + 9 * 60 * 60 * 1000);
    const shifted = new Date(jst.getTime() - 5 * 60 * 60 * 1000);
    const pad = (value: number, length: number): string => String(value).padStart(length, '0');
    const date = `${pad(shifted.getUTCFullYear(), 4)}${pad(shifted.getUTCMonth() + 1, 2)}${pad(shifted.getUTCDate(), 2)}`;
    const next = new Date(Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate() + 1));
    const nextDate = `${pad(next.getUTCFullYear(), 4)}${pad(next.getUTCMonth() + 1, 2)}${pad(next.getUTCDate(), 2)}`;
    return { from: `${date}_050000`, to: `${nextDate}_050000` };
}

/** XML の単純なタグの中身を取り出す (エンティティは &amp; だけ戻す)。 */
export function xmlTag(xml: string, name: string): string {
    return (xml.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`))?.[1] ?? '').replace(/&amp;/g, '&');
}

export function xmlItems(xml: string, itemName: string): string[] {
    return xml.match(new RegExp(`<${itemName}[\\s\\S]*?</${itemName}>`, 'g')) ?? [];
}

const PRIVATE_ADDRESS =
    /^(0\.|10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|::|f[cde])/i;

/** 内部ネットワークのアドレスかどうか (IPv4-mapped IPv6 の ::ffff:192.168.x も :: で弾く)。 */
export function isPrivateAddress(address: string): boolean {
    return PRIVATE_ADDRESS.test(address);
}

export function normalizeProgramTitle(value: string): string {
    return value
        .normalize('NFKC')
        .replace(/[\s!?・「」『』\-~〜]/g, '')
        .toLowerCase();
}

/** 作品名が番組名と同一視できるか。どちらが短いかは問わない。 */
export function titlesMatch(programName: string, title: string): boolean {
    const name = normalizeProgramTitle(programName);
    const candidate = normalizeProgramTitle(title);
    return candidate !== '' && name !== '' && (name.includes(candidate) || candidate.includes(name));
}

/** HTML から og:image の URL を取り、相対参照なら baseUrl 基準で絶対化する。 */
export function extractOgImage(html: string, baseUrl: string): string | null {
    const meta = html.match(/<meta[^>]+og:image["'][^>]*>/i)?.[0];
    const content = meta?.match(/content=["']([^"']+)["']/i)?.[1];
    if (typeof content === 'undefined' || content === '') return null;
    try {
        return new URL(content.replace(/&amp;/g, '&'), baseUrl).href.replace(/^http:/, 'https:');
    } catch {
        return null;
    }
}
