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
