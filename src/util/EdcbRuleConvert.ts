import { splitEdcbNotKey } from '../model/api/edcb/ctrlcmd/CtrlCmdStructs';
/**
 * EPGStation のルールと EDCB の自動予約 (EPG 自動予約) の相互変換。副作用がなく、テストしやすいよう独立させている。
 * 両者の検索条件は完全には対応しないため、変換できない条件があれば `unsupported` に理由を並べ、ok を false にする
 * (一部だけ変換して動作が変わるコピーは作らない)。
 */

export interface ConvChannel {
    id: number;
    networkId: number;
    serviceId: number;
    /** 'GR' | 'BS' | 'CS' | 'SKY' | 'NW1'... | 'BS4K' | 'CS4K' */
    channelType: string;
}

/** EDCB のサービス (onid / tsid / sid)。EPGStation の局には tsid がないため、EDCB のサービス一覧から引く */
export interface ConvService {
    onid: number;
    tsid: number;
    sid: number;
}

export interface ConvContent {
    contentNibble: number;
    userNibble: number;
}

export interface ConvDate {
    startDayOfWeek: number;
    startHour: number;
    startMin: number;
    endDayOfWeek: number;
    endHour: number;
    endMin: number;
}

/** EDCB の自動予約の検索条件 (EdcbAutoAddKeySpec と同じ形。bigint のサービスキーを含む) */
export interface ConvEdcbKey {
    andKey: string;
    notKey: string;
    keyDisabled: boolean;
    caseSensitive: boolean;
    regExp: boolean;
    titleOnly: boolean;
    contents: ConvContent[];
    dates: ConvDate[];
    serviceKeys: bigint[];
    aimai: boolean;
    notContent: boolean;
    notDate: boolean;
    freeCa: number;
    durationMin: number;
    durationMax: number;
    chkRecEnd: boolean;
    chkRecDay: number;
}

export interface ConvRuleSearchOption {
    keyword?: string;
    ignoreKeyword?: string;
    ignoreKeywordMatch?: 'all' | 'any';
    isFuzzy?: boolean;
    isGenreExclusion?: boolean;
    isChannelExclusion?: boolean;
    isTimeExclusion?: boolean;
    keyCS?: boolean;
    keyRegExp?: boolean;
    name?: boolean;
    description?: boolean;
    extended?: boolean;
    ignoreKeyCS?: boolean;
    ignoreKeyRegExp?: boolean;
    ignoreName?: boolean;
    ignoreDescription?: boolean;
    ignoreExtended?: boolean;
    channelIds?: number[];
    genres?: { genre: number; subGenre?: number }[];
    times?: { start?: number; range?: number; startMinute?: number; rangeMinute?: number; week: number }[];
    isFree?: boolean;
    durationMin?: number;
    durationMax?: number;
    searchPeriods?: unknown[];
    [flag: string]: unknown;
}

export interface ConvRuleReserveOption {
    enable: boolean;
    allowEndLack: boolean;
    startMarginSec?: number | null;
    endMarginSec?: number | null;
    priority?: number;
    avoidDuplicate: boolean;
    [key: string]: unknown;
}

export interface ConvRule {
    isTimeSpecification: boolean;
    searchOption: ConvRuleSearchOption;
    reserveOption: ConvRuleReserveOption;
    [key: string]: unknown;
}

/** 放送波の種類を表す、ルールの検索条件のフラグ名 (NW1〜NW40 は別に調べる) */
const FIXED_TYPE_FLAGS = ['GR', 'BS', 'CS', 'SKY', 'BS4K', 'CS4K'];

const isNetworkTypeFlag = (key: string): boolean => /^NW([1-9]|[1-3][0-9]|40)$/.test(key);

export interface ConvToEdcbResult {
    ok: boolean;
    /** 変換できない条件の理由 (ok が false のとき 1 件以上) */
    unsupported: string[];
    /** 変換した EDCB の検索条件 (ok のときだけ) */
    key: ConvEdcbKey | null;
    /** EDCB の優先度 (1〜5)・マージン (秒。両方そろうときだけ。無ければ null で EDCB の既定に従う) */
    priority: number;
    startMarginSec: number | null;
    endMarginSec: number | null;
}

const clampPriority = (value: unknown): number =>
    typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 5 ? value : 2;

/**
 * ルールの時間帯 (SearchTime) を EDCB の曜日・時間帯の条件へ。曜日ごとに、その曜日の開始時刻から指定の長さの窓を作る
 * (日をまたぐ窓は終了の曜日が翌日になる)。範囲が 0 以下・24 時間以上のものは変換できない
 * @param times: ConvRuleSearchOption['times']
 * @return { dates: ConvDate[]; unsupported: string[] }
 */
export const convertRuleTimesToEdcbDates = (
    times: ConvRuleSearchOption['times'],
): { dates: ConvDate[]; unsupported: string[] } => {
    const dates: ConvDate[] = [];
    const unsupported: string[] = [];
    for (const time of times ?? []) {
        const startMinutes = (time.start ?? 0) * 60 + (time.startMinute ?? 0);
        const rangeMinutes = typeof time.rangeMinute === 'number' ? time.rangeMinute : (time.range ?? 0) * 60;
        if (
            startMinutes < 0 ||
            startMinutes >= 24 * 60 ||
            rangeMinutes <= 0 ||
            rangeMinutes >= 24 * 60 ||
            (time.week & 0x7f) === 0
        ) {
            unsupported.push('時間帯の指定 (範囲が 24 時間以上など)');
            continue;
        }
        for (let day = 0; day < 7; day++) {
            if ((time.week & (1 << day)) === 0) continue;
            const endTotal = startMinutes + rangeMinutes;
            dates.push({
                startDayOfWeek: day,
                startHour: Math.floor(startMinutes / 60),
                startMin: startMinutes % 60,
                endDayOfWeek: (day + Math.floor(endTotal / (24 * 60))) % 7,
                endHour: Math.floor((endTotal % (24 * 60)) / 60),
                endMin: endTotal % 60,
            });
        }
    }

    return { dates, unsupported };
};

/**
 * EDCB の曜日・時間帯の条件をルールの時間帯 (SearchTime) へ。同じ開始時刻・長さの窓は曜日をまとめる。
 * 窓が 24 時間以上・長さ 0 のものは変換できない
 * @param dates: ConvDate[]
 * @return { times: NonNullable<ConvRuleSearchOption['times']>; unsupported: string[] }
 */
export const convertEdcbDatesToRuleTimes = (
    dates: readonly ConvDate[],
): { times: NonNullable<ConvRuleSearchOption['times']>; unsupported: string[] } => {
    const groups = new Map<string, { start: number; range: number; week: number }>();
    const unsupported: string[] = [];
    for (const date of dates) {
        const startMinutes = date.startHour * 60 + date.startMin;
        let rangeMinutes =
            ((date.endDayOfWeek - date.startDayOfWeek + 7) % 7) * 24 * 60 +
            date.endHour * 60 +
            date.endMin -
            startMinutes;
        if (rangeMinutes <= 0 && date.endDayOfWeek === date.startDayOfWeek) rangeMinutes += 7 * 24 * 60;
        if (rangeMinutes <= 0 || rangeMinutes >= 24 * 60) {
            unsupported.push('24 時間以上の時間帯の条件');
            continue;
        }
        const key = `${startMinutes}:${rangeMinutes}`;
        const group = groups.get(key) ?? { start: startMinutes, range: rangeMinutes, week: 0 };
        group.week |= 1 << date.startDayOfWeek;
        groups.set(key, group);
    }
    const times = [...groups.values()].map(group => {
        const time: NonNullable<ConvRuleSearchOption['times']>[number] = {
            start: Math.floor(group.start / 60),
            range: Math.max(Math.floor(group.range / 60), 1),
            week: group.week,
        };
        if (group.start % 60 !== 0) time.startMinute = group.start % 60;
        if (group.range % 60 !== 0 || Math.floor(group.range / 60) < 1) time.rangeMinute = group.range;

        return time;
    });

    return { times, unsupported };
};

/**
 * EPGStation のルールを EDCB の自動予約の検索条件へ変換する。変換できない条件があれば ok を false にして理由を返す
 * @param rule: ConvRule
 * @param channels: ConvChannel[] EPGStation の局 (局 ID と放送波の種類から onid/sid を引く)
 * @param services: ConvService[] EDCB のサービス (tsid を引く)
 * @return ConvToEdcbResult
 */
export const convertRuleToEdcb = (
    rule: ConvRule,
    channels: readonly ConvChannel[],
    services: readonly ConvService[],
): ConvToEdcbResult => {
    const unsupported: string[] = [];
    const so = rule.searchOption;
    const ro = rule.reserveOption;

    if (rule.isTimeSpecification === true) unsupported.push('時刻指定のルール (番組の検索ではない)');
    if (typeof so.keyword !== 'string' || so.keyword.trim() === '') {
        if ((so.genres?.length ?? 0) === 0 && (so.channelIds?.length ?? 0) === 0)
            unsupported.push('検索キーワードもジャンルも局も指定がない');
    }
    if (so.ignoreKeywordMatch === 'all' && (so.ignoreKeyword ?? '') !== '')
        unsupported.push('除外キーワードを「すべて含む」で除く指定 (EDCB はいずれか含むものを除く)');
    if ((so.ignoreKeyword ?? '') !== '') {
        if (so.ignoreKeyCS === true && so.keyCS !== true)
            unsupported.push('除外キーワードだけ大文字小文字を区別する指定');
        if ((so.ignoreKeyRegExp === true) !== (so.keyRegExp === true))
            unsupported.push('検索キーワードと除外キーワードで正規表現の指定が違う');
        if (so.ignoreDescription === true || so.ignoreExtended === true)
            unsupported.push('除外キーワードを概要・詳細にも適用する指定');
    }
    if (so.isFree === true) unsupported.push('無料放送のみの指定');
    if ((so.searchPeriods?.length ?? 0) > 0) unsupported.push('検索期間の指定');
    if (so.isChannelExclusion === true) unsupported.push('放送局を除外する指定');
    if (
        typeof so.keyword === 'string' &&
        so.keyword !== '' &&
        so.name !== true &&
        (so.description === true || so.extended === true)
    ) {
        unsupported.push('概要・詳細だけを検索する指定 (EDCB は番組名を含めて検索する)');
    }

    // 放送局: 局 ID の指定を優先し、なければ放送波の種類の指定から展開する (すべて/未指定は全局)
    const serviceKeys: bigint[] = [];
    const chosen: ConvChannel[] = [];
    if ((so.channelIds?.length ?? 0) > 0) {
        for (const id of so.channelIds ?? []) {
            const channel = channels.find(item => item.id === id);
            if (channel === undefined) {
                unsupported.push(`局 ID ${id} が EPGStation に無い`);
            } else {
                chosen.push(channel);
            }
        }
    } else {
        const flagged = Object.keys(so).filter(
            key => (FIXED_TYPE_FLAGS.includes(key) || isNetworkTypeFlag(key)) && so[key] === true,
        );
        const all = Object.keys(so).filter(key => FIXED_TYPE_FLAGS.includes(key) || isNetworkTypeFlag(key));
        if (flagged.length > 0 && flagged.length < all.length) {
            chosen.push(...channels.filter(channel => flagged.includes(channel.channelType)));
        }
    }
    for (const channel of chosen) {
        const service = services.find(item => item.onid === channel.networkId && item.sid === channel.serviceId);
        if (service === undefined) {
            unsupported.push(`局 ${channel.id} が EDCB のサービス一覧に無い`);
            continue;
        }
        serviceKeys.push((BigInt(service.onid) << 32n) | (BigInt(service.tsid) << 16n) | BigInt(service.sid));
    }

    const { dates, unsupported: timeUnsupported } = convertRuleTimesToEdcbDates(so.times);
    unsupported.push(...timeUnsupported);

    const contents: ConvContent[] = (so.genres ?? []).map(genre => ({
        contentNibble:
            ((genre.genre & 0xff) << 8) | (typeof genre.subGenre === 'number' ? genre.subGenre & 0xff : 0xff),
        userNibble: 0xffff,
    }));

    // ルールの番組の長さは秒、EDCB は分。分に直せない (60 の倍数でない) ものは変換できない
    const toMinutes = (value: unknown): number => {
        if (typeof value !== 'number' || Number.isFinite(value) === false || value <= 0) return 0;
        if (value % 60 !== 0) {
            unsupported.push('番組の長さの指定が分単位でない (EDCB は分単位)');

            return 0;
        }

        return value / 60;
    };
    const durationMin = toMinutes(so.durationMin);
    const durationMax = toMinutes(so.durationMax);
    if (durationMin > 9999 || durationMax > 9999) unsupported.push('番組の長さの指定が大きすぎる');

    if (unsupported.length > 0) {
        return {
            ok: false,
            unsupported: [...new Set(unsupported)],
            key: null,
            priority: 2,
            startMarginSec: null,
            endMarginSec: null,
        };
    }

    const hasMargins = typeof ro.startMarginSec === 'number' && typeof ro.endMarginSec === 'number';

    return {
        ok: true,
        unsupported: [],
        key: {
            andKey: so.keyword ?? '',
            notKey: so.ignoreKeyword ?? '',
            keyDisabled: ro.enable === false,
            caseSensitive: so.keyCS === true,
            regExp: so.keyRegExp === true,
            titleOnly: so.name === true && so.description !== true && so.extended !== true,
            contents,
            dates,
            serviceKeys,
            aimai: so.isFuzzy === true,
            notContent: so.isGenreExclusion === true && contents.length > 0,
            notDate: so.isTimeExclusion === true && dates.length > 0,
            freeCa: 0,
            durationMin,
            durationMax,
            chkRecEnd: false,
            chkRecDay: 6,
        },
        priority: clampPriority(ro.priority),
        startMarginSec: hasMargins ? (ro.startMarginSec as number) : null,
        endMarginSec: hasMargins ? (ro.endMarginSec as number) : null,
    };
};

export interface ConvToRuleResult {
    ok: boolean;
    unsupported: string[];
    /** 変換したルール (ok のときだけ) */
    rule: ConvRule | null;
}

/**
 * EDCB の自動予約をルールへ変換する。変換できない条件があれば ok を false にして理由を返す
 * @param key: ConvEdcbKey
 * @param option: { priority: number; startMarginSec: number | null; endMarginSec: number | null; recEnabled: boolean }
 * @param channels: ConvChannel[]
 * @return ConvToRuleResult
 */
export const convertEdcbToRule = (
    key: ConvEdcbKey,
    option: { priority: number; startMarginSec: number | null; endMarginSec: number | null; recEnabled: boolean },
    channels: readonly ConvChannel[],
): ConvToRuleResult => {
    const unsupported: string[] = [];
    if (key.chkRecEnd === true)
        unsupported.push('録画済みの同じ番組を除く指定 (EPGStation の重複排除とは仕組みが違う)');
    if (key.freeCa !== 0) unsupported.push('無料・有料の指定');
    if (key.andKey === '' && key.contents.length === 0 && key.serviceKeys.length === 0)
        unsupported.push('検索キーワードもジャンルも局も指定がない');

    const channelIds: number[] = [];
    for (const serviceKey of key.serviceKeys) {
        const onid = Number((serviceKey >> 32n) & 0xffffn);
        const sid = Number(serviceKey & 0xffffn);
        const channel = channels.find(item => item.networkId === onid && item.serviceId === sid);
        if (channel === undefined) {
            unsupported.push(`サービス onid=${onid} sid=${sid} が EPGStation の局に無い`);
        } else {
            channelIds.push(channel.id);
        }
    }

    const { times, unsupported: timeUnsupported } = convertEdcbDatesToRuleTimes(key.dates);
    unsupported.push(...timeUnsupported);

    // 時間帯の条件が全曜日・全時間 (0:00〜24:00 を埋める) になっているものは、条件なしと同じ
    const genres = key.contents.map(content => {
        const lv1 = (content.contentNibble >> 8) & 0xff;
        const lv2 = content.contentNibble & 0xff;

        return lv2 === 0xff ? { genre: lv1 } : { genre: lv1, subGenre: lv2 };
    });

    if (unsupported.length > 0) {
        return { ok: false, unsupported: [...new Set(unsupported)], rule: null };
    }

    const searchOption: ConvRuleSearchOption = {
        keyword: key.andKey,
        keyCS: key.caseSensitive,
        keyRegExp: key.regExp,
        name: true,
        description: key.titleOnly === false,
        extended: key.titleOnly === false,
        isFuzzy: key.aimai,
    };
    // メモ欄 (:note:…) は除外キーワードではないので除く
    const exclude = splitEdcbNotKey(key.notKey).exclude;
    if (exclude !== '') {
        searchOption.ignoreKeyword = exclude;
        searchOption.ignoreKeywordMatch = 'any';
        searchOption.ignoreKeyCS = key.caseSensitive;
        searchOption.ignoreKeyRegExp = key.regExp;
        searchOption.ignoreName = true;
        searchOption.ignoreDescription = key.titleOnly === false;
        searchOption.ignoreExtended = key.titleOnly === false;
    }
    if (channelIds.length > 0) searchOption.channelIds = channelIds;
    if (genres.length > 0) {
        searchOption.genres = genres;
        searchOption.isGenreExclusion = key.notContent;
    }
    if (times.length > 0) {
        searchOption.times = times;
        searchOption.isTimeExclusion = key.notDate;
    }
    if (key.durationMin > 0) searchOption.durationMin = key.durationMin * 60;
    if (key.durationMax > 0) searchOption.durationMax = key.durationMax * 60;

    const reserveOption: ConvRuleReserveOption = {
        enable: key.keyDisabled === false && option.recEnabled,
        allowEndLack: true,
        avoidDuplicate: false,
        priority: option.priority,
    };
    if (option.startMarginSec !== null && option.endMarginSec !== null) {
        reserveOption.startMarginSec = option.startMarginSec;
        reserveOption.endMarginSec = option.endMarginSec;
    }

    return { ok: true, unsupported: [], rule: { isTimeSpecification: false, searchOption, reserveOption } };
};
