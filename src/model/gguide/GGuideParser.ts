/** Pure parsers for the JSON shapes used by the CablePlus G-GUIDE EPG API. */

export interface GuideChannel {
    gcn: string;
    networkId: number;
    serviceId: number;
    name: string;
    threeDigits?: string;
    mainGcn?: string;
    serviceType: string;
    adult: boolean;
    shop: boolean;
    is4k: boolean;
    c4k: boolean;
    type: string;
}

export interface GuideListing {
    gcn: string;
    eid: string;
    title: string;
    shortDesc?: string;
    startAt: number;
    endAt: number;
    genre1?: number;
    subGenre1?: number;
    genre2?: number;
    subGenre2?: number;
    genre3?: number;
    subGenre3?: number;
}

/** 形式違いのため読み飛ばした要素の数。stations は応答から欠けた局の GCN */
export interface GuideSkips {
    channels: number;
    listings: number;
    details: number;
    stations: string[];
}

export const createGuideSkips = (): GuideSkips => ({ channels: 0, listings: 0, details: 0, stations: [] });

type JsonObject = Record<string, unknown>;

const object = (value: unknown, path: string): JsonObject => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        throw new TypeError(`${path} must be an object`);
    }
    return value as JsonObject;
};

const array = (value: unknown, path: string): unknown[] => {
    if (!Array.isArray(value)) throw new TypeError(`${path} must be an array`);
    return value;
};

const string = (value: unknown, path: string): string => {
    if (typeof value === 'string' && value.length > 0) return value;
    if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return String(value);
    throw new TypeError(`${path} must be a non-empty string or non-negative integer`);
};

const integer = (value: unknown, path: string, min = 0, max = Number.MAX_SAFE_INTEGER): number => {
    if (typeof value === 'string' && /^\d+$/.test(value)) value = Number(value);
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
        throw new TypeError(`${path} must be an integer between ${min} and ${max}`);
    }
    return value;
};

/** 任意項目は形式違いなら無いものとして扱う */
const optional = <T>(read: () => T): T | undefined => {
    try {
        return read();
    } catch {
        return undefined;
    }
};

const parseClock = (value: unknown, path: string): number => {
    // 実 API は starttime / duration を深夜 0 時起点の秒数 (整数) で返す
    if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value;
    const text = value;
    if (typeof text !== 'string' || !/^\d{1,6}$/.test(text))
        throw new TypeError(`${path} must be HHmmss digits or seconds`);
    const padded = text.padStart(6, '0');
    const hours = Number(padded.slice(0, 2));
    const minutes = Number(padded.slice(2, 4));
    const seconds = Number(padded.slice(4, 6));
    if (minutes > 59 || seconds > 59) throw new TypeError(`${path} is not a valid HHmmss value`);
    return hours * 3600 + minutes * 60 + seconds;
};

const parseStartAt = (dateValue: unknown, timeValue: unknown): number => {
    if (typeof dateValue === 'number') dateValue = String(dateValue);
    if (typeof dateValue !== 'string' || !/^\d{8}$/.test(dateValue)) throw new TypeError('startdate must be yyyyMMdd');
    const seconds = parseClock(timeValue, 'starttime');
    if (seconds >= 24 * 60 * 60) throw new TypeError('starttime hour must be between 00 and 23');
    const year = Number(dateValue.slice(0, 4));
    const month = Number(dateValue.slice(4, 6));
    const day = Number(dateValue.slice(6, 8));
    const utc =
        Date.UTC(year, month - 1, day, Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60) -
        9 * 60 * 60 * 1000;
    const jst = new Date(utc + 9 * 60 * 60 * 1000);
    if (jst.getUTCFullYear() !== year || jst.getUTCMonth() !== month - 1 || jst.getUTCDate() !== day) {
        throw new TypeError('startdate is not a calendar date');
    }
    return utc;
};

const parseGenres = (value: unknown, target: Partial<GuideListing>): void => {
    if (!Array.isArray(value)) return;
    // ARIB の大分類/中分類を上下4bitから同じコードへ写像し、Program が扱う先頭3組を残す。
    value
        .map(raw => optional(() => integer(raw, 'genre', 0, 255)))
        .filter((packed): packed is number => packed !== undefined)
        .slice(0, 3)
        .forEach((packed, index) => {
            const slot = index + 1;
            target[`genre${slot}` as 'genre1' | 'genre2' | 'genre3'] = packed >> 4;
            target[`subGenre${slot}` as 'subGenre1' | 'subGenre2' | 'subGenre3'] = packed & 15;
        });
};

const digits = (value: unknown, path: string, max: number): string => {
    const result = string(value, path);
    if (result.length > max || !/^\d+$/.test(result)) throw new TypeError(`${path} must be up to ${max} digits`);
    return result;
};

const parseChannel = (value: unknown, path: string, type: string): GuideChannel => {
    const item = object(value, path);
    const mainGcn = optional(() => digits(object(item.main, 'main').gcn, 'main.gcn', 32));
    const threeDigits = optional(() => string(item.threeDigits, 'threeDigits'));
    return {
        gcn: digits(item.gcn, `${path}.gcn`, 32),
        networkId: integer(item.networkId, `${path}.networkId`, 0, 65535),
        serviceId: integer(item.serviceId, `${path}.serviceId`, 0, 65535),
        name: string(item.name, `${path}.name`),
        ...(threeDigits === undefined || threeDigits.length > 255 ? {} : { threeDigits }),
        ...(mainGcn === undefined ? {} : { mainGcn }),
        serviceType: String(optional(() => integer(item.serviceType, 'serviceType')) ?? 1),
        adult: item.adult === true,
        shop: item.shop === true,
        is4k: item['4k'] === true,
        c4k: item.c4k === true,
        type,
    };
};

/** 一覧そのものの形式違いは例外、局ごとの形式違いは skips へ数えて読み飛ばす */
export const parseChannels = (json: unknown, type: string, skips = createGuideSkips()): GuideChannel[] => {
    if (!type) throw new TypeError('type must be a non-empty string');
    const root = object(json, 'response');
    const channelList = object(root.ChannelList, 'ChannelList');
    return array(channelList.channel, 'ChannelList.channel').flatMap((value, index) => {
        const channel = optional(() => parseChannel(value, `ChannelList.channel[${index}]`, type));
        if (channel) return [channel];
        skips.channels++;
        return [];
    });
};

const parseProgram = (raw: unknown, gcn: string): GuideListing => {
    const program = object(raw, 'program');
    const startAt = parseStartAt(program.startdate, program.starttime);
    const duration = parseClock(program.duration, 'duration');
    if (duration <= 0) throw new TypeError('duration must be positive');
    const result: GuideListing = {
        gcn,
        eid: digits(program.id, 'id', 64),
        title: string(program.title, 'title'),
        startAt,
        endAt: startAt + duration * 1000,
        ...(typeof program.shortDesc === 'string' && program.shortDesc !== '' ? { shortDesc: program.shortDesc } : {}),
    };
    parseGenres(program.genre, result);
    return result;
};

/**
 * 応答が配列でない場合は例外。局・番組ごとの形式違いは読み飛ばす。
 * expectedGcns のうち番組を読めなかった局は skips.stations に入れる
 */
export const parseListings = (
    json: unknown,
    expectedGcns?: readonly string[],
    skips = createGuideSkips(),
): GuideListing[] => {
    const received = new Set<string>();
    const result = array(json, 'response').flatMap(value => {
        const listing = optional(() => {
            const item = object(object(value, 'wrapper').Listing, 'Listing');
            const gcn = digits(item['@gcn'], '@gcn', 32);
            if (expectedGcns && !expectedGcns.includes(gcn)) throw new TypeError('unexpected gcn');
            return { gcn, programs: array(item.program, 'program') };
        });
        if (!listing) {
            skips.listings++;
            return [];
        }
        const rows = listing.programs.flatMap(raw => {
            const row = optional(() => parseProgram(raw, listing.gcn));
            if (row) return [row];
            skips.listings++;
            return [];
        });
        if (rows.length || !listing.programs.length) received.add(listing.gcn);
        return rows;
    });
    skips.stations.push(...(expectedGcns ?? []).filter(gcn => !received.has(gcn)));
    return result;
};

export const parseDetail = (
    json: unknown,
    skips = createGuideSkips(),
): { ebisId?: string; longDesc?: string; talents?: string[] } => {
    const root = object(json, 'response');
    const detail = object(root.Detail, 'Detail');
    const strings = (value: unknown): string[] | undefined => {
        if (value === undefined || value === null) return undefined;
        if (!Array.isArray(value)) {
            skips.details++;
            return undefined;
        }
        const result = value.filter((item): item is string => typeof item === 'string' && item !== '');
        skips.details += value.length - result.length;
        return result;
    };
    const longDesc = typeof detail.longDesc === 'string' ? detail.longDesc : strings(detail.longDesc)?.join('\n');
    const talents = strings(detail.talents);
    const ebisId =
        typeof detail.ebisId === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(detail.ebisId) ? detail.ebisId : undefined;
    return {
        ...(ebisId ? { ebisId } : {}),
        ...(longDesc ? { longDesc } : {}),
        ...(talents === undefined ? {} : { talents }),
    };
};
