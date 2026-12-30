import { createHash } from 'crypto';
import type * as mapid from '../../../node_modules/mirakurun/api';
import type IChannelTypeIndex from '../db/IChannelTypeHash';
import type { GuideSnapshot } from './GGuideClient';
import type { GuideChannel } from './GGuideParser';

export interface GuideBatch {
    /** この一覧で置き換える局。空は全局 */
    channelIds: number[];
    channels: GuideChannel[];
    programs: {
        program: mapid.Program;
        mapping: { programId: number; channelId: number; startAt: number; gcn: string; eid: string };
    }[];
}

export const guideSlot = (channelId: number, startAt: number): string => channelId + ':' + startAt;

/** EIT の確定時刻による最終照合は ProgramDB の保存直前に行う。 */
export function mergeGuide(
    index: IChannelTypeIndex,
    snapshot: GuideSnapshot,
    occupied: Set<string>,
    now: number,
    channelIds: number[] = [],
): GuideBatch {
    const targets = new Set(channelIds);
    const byGcn = new Map(snapshot.channels.map(channel => [channel.gcn, channel]));
    const programs: GuideBatch['programs'] = [];
    const ids = new Set<number>();
    for (const row of snapshot.listings) {
        if (row.endAt <= now) continue;
        const station = byGcn.get(row.gcn);
        if (!station) continue;
        const { networkId, serviceId } = station;
        const channel = index[networkId]?.[serviceId];
        if (!channel || (targets.size && !targets.has(channel.id))) continue;
        const slot = guideSlot(channel.id, row.startAt);
        if (occupied.has(slot)) continue;
        // Mirakurun の正の ID と分離し、JS の安全整数範囲内で同じ放送枠を再現する。
        const id = -1 - Number.parseInt(createHash('sha256').update(slot).digest('hex').slice(0, 13), 16);
        if (ids.has(id)) continue;
        ids.add(id);
        occupied.add(slot);
        const genres: mapid.ProgramGenre[] = [];
        for (const n of [1, 2, 3] as const) {
            const lv1 = row[`genre${n}`];
            const lv2 = row[`subGenre${n}`];
            if (lv1 !== undefined && lv2 !== undefined) genres.push({ lv1, lv2, un1: 0, un2: 0 });
        }
        programs.push({
            program: {
                id,
                eventId: -1,
                networkId,
                serviceId,
                startAt: row.startAt,
                duration: row.endAt - row.startAt,
                name: row.title,
                description: row.shortDesc,
                isFree: false,
                genres,
            },
            mapping: { programId: id, channelId: channel.id, startAt: row.startAt, gcn: row.gcn, eid: row.eid },
        });
    }
    return { channelIds, channels: snapshot.channels, programs };
}
