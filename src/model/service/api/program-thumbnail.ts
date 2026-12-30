import { lookup } from 'dns/promises';
import { Operation } from 'express-openapi';
import { parseSyobocalDate } from '../../metadata/syobocal/SyobocalXml';
import {
    extractOgImage,
    isPrivateAddress,
    syobocalBroadcastDayRange,
    titlesMatch,
    xmlItems,
    xmlTag,
} from '../../../util/ProgramThumbnailUtil';
import * as api from '../api';

// しょぼいカレンダーで番組を特定し、公式サイトの og:image を返す (画像は保存しない)。
// 番組表の詳細を開くたびに外部へ行くので、結果は 24 時間キャッシュする。
interface Thumbnail {
    image: string | null;
    page: string | null;
}

interface CacheEntry {
    at: number;
    value: Thumbnail;
}

const cache = new Map<string, CacheEntry>();
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const CACHE_MAX_ENTRIES = 500;
const FETCH_TIMEOUT_MS = 8000;
const START_TIME_TOLERANCE_MS = 15 * 60 * 1000;
const SYOBOI = 'https://cal.syoboi.jp/db.php';

const fetch$ = async (url: string): Promise<Response> =>
    fetch(url, {
        redirect: 'manual',
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        headers: { 'User-Agent': 'EPGStation-thumbnail' },
    });

/** 内部ネットワーク宛ての取得を防ぐ (公式サイト URL は外部の番組表から来るため)。 */
async function isPublicUrl(url: string): Promise<boolean> {
    let parsed: URL;
    try {
        parsed = new URL(url);
    } catch {
        return false;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    try {
        const addresses = await lookup(parsed.hostname, { all: true });
        return addresses.length > 0 && addresses.every(address => isPrivateAddress(address.address) === false);
    } catch {
        return false;
    }
}

async function fetchOgImage(start: string): Promise<string | null> {
    let url = start;
    for (let redirect = 0; redirect < 4; redirect++) {
        if ((await isPublicUrl(url)) === false) return null;
        const response = await fetch$(url);
        const location = response.headers.get('location');
        if (response.status >= 300 && response.status < 400 && location !== null) {
            url = new URL(location, url).href;
            continue;
        }
        const image = extractOgImage((await response.text()).slice(0, 300000), url);
        if (image === null || (await isPublicUrl(image)) === false) return null;
        return image;
    }
    return null;
}

async function find(name: string, startAt: number): Promise<Thumbnail> {
    const range = syobocalBroadcastDayRange(startAt);
    const progXml = await (await fetch$(`${SYOBOI}?Command=ProgLookup&Range=${range.from}-${range.to}`)).text();
    // 放送日の全件が返るので、開始時刻が近い放送の作品 ID だけ残す
    const tids = [
        ...new Set(
            xmlItems(progXml, 'ProgItem')
                .filter(item => {
                    const airedAt = parseSyobocalDate(xmlTag(item, 'StTime'));
                    return typeof airedAt === 'number' && Math.abs(airedAt - startAt) <= START_TIME_TOLERANCE_MS;
                })
                .map(item => xmlTag(item, 'TID'))
                .filter(tid => /^\d+$/.test(tid)),
        ),
    ];
    if (tids.length === 0) return { image: null, page: null };

    const titlesXml = await (
        await fetch$(`${SYOBOI}?Command=TitleLookup&TID=${tids.join(',')}&Fields=TID,Title,Comment`)
    ).text();
    for (const item of xmlItems(titlesXml, 'TitleItem')) {
        const title = xmlTag(item, 'Title');
        if (titlesMatch(name, title) === false) continue;
        const official = xmlTag(item, 'Comment').match(/\[\[公式[^\]]*?(https?:\/\/[^\s\]]+)/)?.[1];
        return {
            image: official !== undefined ? await fetchOgImage(official).catch(() => null) : null,
            page: official ?? `https://cal.syoboi.jp/tid/${xmlTag(item, 'TID')}`,
        };
    }
    return { image: null, page: null };
}

export const get: Operation = async (req, res) => {
    try {
        const name = String(req.query.name ?? '');
        const startAt = Number(req.query.startAt);
        if (name.trim() === '' || Number.isFinite(startAt) === false || startAt <= 0) {
            api.responseError(res, { code: 400, message: 'name and startAt are required' });
            return;
        }
        const key = `${startAt}:${name}`;
        const cached = cache.get(key);
        if (cached === undefined || Date.now() - cached.at > CACHE_TTL_MS) {
            const value = await find(name, startAt);
            if (cache.size >= CACHE_MAX_ENTRIES) cache.clear();
            cache.set(key, { at: Date.now(), value });
        }
        api.responseJSON(res, 200, cache.get(key)?.value ?? { image: null, page: null });
    } catch (err: unknown) {
        api.responseServerError(res, api.getErrorMessage(err));
    }
};

get.apiDoc = {
    summary: '番組のサムネイル取得',
    tags: ['schedules'],
    description: 'しょぼいカレンダーから番組の公式サイトと代表画像 (og:image) を返す。画像は保存しない',
    parameters: [
        { in: 'query', name: 'name', required: true, schema: { type: 'string', maxLength: 300 } },
        { in: 'query', name: 'startAt', required: true, schema: { type: 'integer' } },
    ],
    responses: { 200: { description: 'ok' }, default: { description: '予期しないエラー' } },
};
