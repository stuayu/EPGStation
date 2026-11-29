import * as apid from '../../../../../api';
import { ChannelTypeFilter } from './widgetSettings';

/**
 * 放送波の絞り込み設定から番組表 API の放送波フラグを作る
 * 'all' は全放送波を true にする (存在しない放送波はサーバ側で結果に含まれないため問題ない)
 * @param channelType: 放送波の絞り込み
 * @return GR/BS/CS/SKY/NW1〜NW40 の真偽値
 */
export function createBroadcastWaveFlags(channelType: ChannelTypeFilter): Omit<apid.ScheduleOption, 'startAt' | 'endAt' | 'isHalfWidth'> {
    const flags: Record<string, boolean> = {
        GR: channelType === 'all' || channelType === 'GR',
        BS: channelType === 'all' || channelType === 'BS',
        CS: channelType === 'all' || channelType === 'CS',
        SKY: channelType === 'all' || channelType === 'SKY',
    };
    for (let n = 1; n <= 40; n++) {
        flags[`NW${n}`] = channelType === 'all' || channelType === 'NW';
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
