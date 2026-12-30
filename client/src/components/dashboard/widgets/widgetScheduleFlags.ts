import type * as apid from '../../../../../api';
import type { ChannelTypeFilter } from './widgetSettings';

/**
 * 番組表 API (GET /api/schedules) が必須で受け取る放送波フラグの全種。
 * サーバは全種が無いと 400 を返すため、ここを増やすときは api.yml の /schedules と揃えること。
 * BS4K / CS4K は BS / CS へ読み替えない (別の放送波として扱う)
 */
export const BROADCAST_WAVE_FLAG_KEYS: readonly string[] = Object.freeze([
    'GR',
    'BS',
    'CS',
    'SKY',
    ...Array.from({ length: 40 }, (_value, index) => `NW${index + 1}`),
    'BS4K',
    'CS4K',
]);

/**
 * 放送波の絞り込み設定から番組表 API の放送波フラグを作る
 * 'all' は全放送波を true にする (存在しない放送波はサーバ側で結果に含まれないため問題ない)。
 * 'NW' は NW1〜NW40 だけを true にする
 * @param channelType: 放送波の絞り込み
 * @return BROADCAST_WAVE_FLAG_KEYS の全キーを持つ真偽値
 */
export function createBroadcastWaveFlags(channelType: ChannelTypeFilter): Omit<apid.ScheduleOption, 'startAt' | 'endAt' | 'isHalfWidth'> {
    const flags: Record<string, boolean> = {};
    for (const key of BROADCAST_WAVE_FLAG_KEYS) {
        flags[key] = channelType === 'all' || channelType === key || (channelType === 'NW' && /^NW\d+$/.test(key));
    }

    return flags as unknown as Omit<apid.ScheduleOption, 'startAt' | 'endAt' | 'isHalfWidth'>;
}

/**
 * 番組が放送波の絞り込みに合うかを判定する
 * @param channelType: 放送波の絞り込み
 * @param channel: 番組表の放送局 (channelType を持つ)
 */
export function matchesChannelType(channelType: ChannelTypeFilter, channel: apid.ScheduleChannleItem): boolean {
    if (channelType === 'all') {
        return true;
    }
    if (channelType === 'NW') {
        return /^NW\d+$/.test(String(channel.channelType));
    }

    return String(channel.channelType) === channelType;
}

/** 放送波タブの表示名 (設定画面の放送波の選択肢と同じ表記) */
export const BROADCAST_WAVE_LABELS: Readonly<Record<Exclude<ChannelTypeFilter, 'all'>, string>> = Object.freeze({
    GR: '地上波',
    BS: 'BS',
    CS: 'CS',
    SKY: 'スカパー',
    NW: '地上波',
    BS4K: 'BS4K',
    CS4K: 'CS4K',
});

/** 放送波タブの並び順 (すべて は常に先頭) */
export const BROADCAST_WAVE_TAB_ORDER: readonly Exclude<ChannelTypeFilter, 'all'>[] = Object.freeze([
    'GR',
    'BS',
    'CS',
    'SKY',
    'BS4K',
    'CS4K',
] as const);

/**
 * 放送局の放送波を、タブの区分へ寄せる。NW1〜NW40 (県外地上波) は 'GR' (地上波) にまとめる。未知の放送波は null
 * @param channel: 番組表の放送局
 */
export function getBroadcastWaveGroup(channel: Pick<apid.ScheduleChannleItem, 'channelType'>): Exclude<ChannelTypeFilter, 'all'> | null {
    const type = String(channel.channelType);
    if (/^NW\d+$/.test(type)) {
        return 'GR';
    }

    return (BROADCAST_WAVE_TAB_ORDER as readonly string[]).includes(type) ? (type as Exclude<ChannelTypeFilter, 'all'>) : null;
}
