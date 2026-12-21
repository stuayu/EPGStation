import BroadcastRegion from '../../channel/BroadcastRegion';
import IDlnaLibrary, { DlnaLibraryChannelFolder, DlnaLiveChannel as BrowseChannel } from './IDlnaLibrary';

export type { BrowseChannel };
const REGION_UNKNOWN = 'unknown';
const regionDefinitions = new BroadcastRegion().getRegions().filter(region => region.id !== 'other');
const groupTitles: Record<string, string> = { gr: '地上波', bs: 'BS', cs: 'CS', sky: 'SKY', other: 'その他' };
const groupOrder = Object.keys(groupTitles);

export const channelGroup = (type: string): string => {
    if (type === 'GR' || /^NW\d+$/.test(type)) return 'gr';
    const group = type.toLowerCase().replace(/4k$/, '');
    return group === 'bs' || group === 'cs' || group === 'sky' ? group : 'other';
};

export const groupTitle = (group: string): string => groupTitles[group];
export const regionKey = (channel: BrowseChannel | undefined): string => {
    if (channel === undefined) return REGION_UNKNOWN;
    const group = channelGroup(channel.type);
    if (group !== 'gr') return group === 'other' ? REGION_UNKNOWN : group;
    return (
        regionDefinitions.find(region => region.name === channel.region || region.id === channel.region)?.id ??
        REGION_UNKNOWN
    );
};
export const regionTitle = (id: string): string =>
    regionDefinitions.find(region => region.id === id)?.name ?? groupTitles[id] ?? '地域未設定';

const regionOrder = (id: string): number =>
    regionDefinitions.find(region => region.id === id)?.order ??
    (id === REGION_UNKNOWN ? 999 : 100 + groupOrder.indexOf(id));
export const sortedRegions = (ids: string[]): string[] =>
    [...new Set(ids)].sort((a, b) => regionOrder(a) - regionOrder(b) || a.localeCompare(b));
export const sortedGroups = (channels: BrowseChannel[]): string[] =>
    groupOrder.filter(group => channels.some(channel => channelGroup(channel.type) === group));

const validChannels = (channels: BrowseChannel[]): BrowseChannel[] =>
    [
        ...new Map(
            channels
                .filter(channel => Number.isSafeInteger(channel.id) && channel.id > 0)
                .map(channel => [channel.id, channel]),
        ).values(),
    ].sort((a, b) => a.id - b.id);

export const liveChannels = async (library: IDlnaLibrary): Promise<BrowseChannel[]> =>
    validChannels((await library.findLiveChannels?.()) ?? []);

/** Only the channel folder index is read, never all recordings; each query is bounded. */
export const recordedRegions = async (library: IDlnaLibrary): Promise<Map<string, DlnaLibraryChannelFolder[]>> => {
    const lookup = new Map((await liveChannels(library)).map(channel => [channel.id, channel]));
    const result = new Map<string, DlnaLibraryChannelFolder[]>();
    const pageSize = 200;
    const seen = new Set<number>();
    const total = await library.countChannelFolders();
    for (let offset = 0; offset < total; offset += pageSize) {
        const folders = await library.findChannelFolderPage(offset, pageSize);
        for (const folder of folders) {
            if (!Number.isSafeInteger(folder.channelId) || folder.channelId <= 0 || seen.has(folder.channelId))
                continue;
            seen.add(folder.channelId);
            const region = regionKey(lookup.get(folder.channelId));
            const list = result.get(region) ?? [];
            list.push(folder);
            result.set(region, list);
        }
        if (folders.length < pageSize) break;
    }
    return result;
};
