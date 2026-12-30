import IDlnaLibrary, { DlnaLibraryItem } from './IDlnaLibrary';
import { buildDidlContainer, buildDidlItem, buildDidlBroadcast, DlnaDidlFilter, parseDidlFilter, wrapDidl } from './DlnaDidl';
import {
    DlnaObject,
    formatChannelObjectId,
    formatItemObjectId,
    formatSeriesObjectId,
    parseDlnaObjectId,
} from './DlnaObjectId';
import { DLNA_FAULT, DlnaSoapFaultError } from './DlnaSoapResponse';
import { BrowseChannel, channelGroup, groupTitle, regionKey, regionTitle, sortedGroups, sortedRegions, liveChannels, recordedRegions } from './DlnaBrowseCatalog';
import { dlnaMimeTypeForPath } from './DlnaMediaType';

/** 1 回の Browse で返す件数の上限 (RequestedCount が 0 のときもこの件数) */
export const DLNA_BROWSE_MAX_COUNT = 200;

export interface DlnaBrowseRequest {
    objectId: string;
    browseFlag: string;
    startingIndex: number;
    requestedCount: number;
    filter?: string;
    sortCriteria?: string;
    // 応答の URL に使う "http://<host>:<port>" (Host ヘッダーで検証済みの値)
    baseUrl: string;
}

type BrowseWithFilter = DlnaBrowseRequest & { selection: DlnaDidlFilter };

export interface DlnaBrowseResponse {
    result: string;
    numberReturned: number;
    totalMatches: number;
}

const ROOT_TITLE = 'EPGStation';

/**
 * ContentDirectory:1 の Browse 本体。階層は 0 → live / recorded。従来のIDも解決する。
 * 件数の多い階層も DB のページングで取り、全件をメモリへ載せない
 */
export default class DlnaContentDirectory {
    private readonly library: IDlnaLibrary;

    /**
     * @param library: IDlnaLibrary 録画データの読み取り口
     */
    constructor(library: IDlnaLibrary) {
        this.library = library;
    }

    /**
     * Browse を処理する。ObjectID の書式・存在は検証し、違反は UPnP の制御エラーで返す
     * @param request: DlnaBrowseRequest
     * @return Promise<DlnaBrowseResponse>
     * @throws DlnaSoapFaultError 不正な ObjectID (701) / 不正な BrowseFlag (402)
     */
    public async browse(request: DlnaBrowseRequest): Promise<DlnaBrowseResponse> {
        const object = parseDlnaObjectId(request.objectId);
        if (object === null) {
            throw new DlnaSoapFaultError(DLNA_FAULT.noSuchObject, 'No such object');
        }
        if (request.browseFlag !== 'BrowseMetadata' && request.browseFlag !== 'BrowseDirectChildren') {
            throw new DlnaSoapFaultError(DLNA_FAULT.invalidArgs, 'Invalid BrowseFlag');
        }
        if (request.browseFlag === 'BrowseMetadata' && request.startingIndex !== 0) {
            throw new DlnaSoapFaultError(DLNA_FAULT.invalidArgs, 'BrowseMetadata requires StartingIndex 0');
        }
        if (request.sortCriteria?.trim()) {
            throw new DlnaSoapFaultError(DLNA_FAULT.unsupportedSortCriteria, 'Unsupported or invalid sort criteria');
        }
        const resolved = { ...request, selection: parseDidlFilter(request.filter) };
        return request.browseFlag === 'BrowseMetadata'
            ? await this.browseMetadata(object, resolved)
            : await this.browseChildren(object, resolved);
    }

    private liveItem(channel: BrowseChannel, { baseUrl, selection }: BrowseWithFilter): string {
        const group = channelGroup(channel.type);
        return buildDidlBroadcast({
            id: `live-item-${channel.id}`,
            parentId: group === 'gr' ? `live-region-${regionKey(channel)}` : `live-type-${group}`,
            title: channel.name,
            resourceUrl: `${baseUrl}/live/${channel.id}.ts`,
        }, selection);
    }

    private async recordedFolders(selection: DlnaDidlFilter): Promise<string[]> {
        return [
            buildDidlContainer({ id: 'all', parentId: 'recorded', title: 'すべての録画', childCount: await this.library.countItems({}) }, selection),
            buildDidlContainer({ id: 'series', parentId: 'recorded', title: 'シリーズ別', childCount: await this.library.countSeriesFolders() }, selection),
            buildDidlContainer({ id: 'channel', parentId: 'recorded', title: '局別', childCount: await this.library.countChannelFolders() }, selection),
            buildDidlContainer({ id: 'recorded-regions', parentId: 'recorded', title: '地域別', childCount: (await recordedRegions(this.library)).size }, selection),
        ];
    }

    /** Build one small catalog level for both BrowseMetadata and BrowseDirectChildren. */
    private async catalog(object: DlnaObject, request: BrowseWithFilter): Promise<{ metadata: string; children: string[] } | null> {
        const container = (id: string, parentId: string, title: string, childCount: number) =>
            buildDidlContainer({ id, parentId, title, childCount }, request.selection);
        switch (object.kind) {
            case 'live': {
                const channels = await liveChannels(this.library);
                const groups = sortedGroups(channels);
                return {
                    metadata: container('live', '0', 'ライブ', groups.length),
                    children: groups.map(group => {
                        const subset = channels.filter(c => channelGroup(c.type) === group);
                        const count = group === 'gr' ? sortedRegions(subset.map(regionKey)).length : subset.length;
                        return container(`live-type-${group}`, 'live', groupTitle(group), count);
                    }),
                };
            }
            case 'recorded':
                return { metadata: container('recorded', '0', '録画', 4), children: await this.recordedFolders(request.selection) };
            case 'live-type': {
                const channels = (await liveChannels(this.library)).filter(c => channelGroup(c.type) === object.group);
                if (channels.length === 0) throw noSuchObject();
                const id = `live-type-${object.group}`;
                const children = object.group === 'gr'
                    ? sortedRegions(channels.map(regionKey)).map(region =>
                        container(`live-region-${region}`, id, regionTitle(region), channels.filter(c => regionKey(c) === region).length))
                    : channels.map(c => this.liveItem(c, request));
                return { metadata: container(id, 'live', groupTitle(object.group), children.length), children };
            }
            case 'live-region': {
                const channels = (await liveChannels(this.library)).filter(c => channelGroup(c.type) === 'gr' && regionKey(c) === object.region);
                if (channels.length === 0) throw noSuchObject();
                return {
                    metadata: container(`live-region-${object.region}`, 'live-type-gr', regionTitle(object.region), channels.length),
                    children: channels.map(c => this.liveItem(c, request)),
                };
            }
            case 'live-item': {
                const channel = (await liveChannels(this.library)).find(c => c.id === object.channelId);
                if (channel === undefined) throw noSuchObject();
                return { metadata: this.liveItem(channel, request), children: [] };
            }
            case 'recorded-regions': {
                const regions = await recordedRegions(this.library);
                return {
                    metadata: container('recorded-regions', 'recorded', '地域別', regions.size),
                    children: sortedRegions([...regions.keys()]).map(region =>
                        container(`recorded-region-${region}`, 'recorded-regions', regionTitle(region), (regions.get(region) ?? []).length)),
                };
            }
            case 'recorded-region': {
                const channels = (await recordedRegions(this.library)).get(object.region);
                if (channels === undefined) throw noSuchObject();
                const id = `recorded-region-${object.region}`;
                return {
                    metadata: container(id, 'recorded-regions', regionTitle(object.region), channels.length),
                    children: channels.map(c => container(`recorded-region-channel-${object.region}-${c.channelId}`, id, c.name ?? `局 ${c.channelId}`, c.count)),
                };
            }
            case 'recorded-region-item': {
                const channel = (await recordedRegions(this.library)).get(object.region)?.find(c => c.channelId === object.channelId);
                const item = channel === undefined ? null : await this.library.findItem(object.videoFileId);
                if (item === null || item.channelId !== object.channelId) throw noSuchObject();
                const parentId = `recorded-region-channel-${object.region}-${object.channelId}`;
                const id = `recorded-region-item-${object.region}-${object.channelId}-${object.videoFileId}`;
                return { metadata: buildItemXml(item, parentId, request.baseUrl, request.selection, id), children: [] };
            }
            case 'recorded-region-channel': {
                const channel = (await recordedRegions(this.library)).get(object.region)?.find(c => c.channelId === object.channelId);
                if (channel === undefined) throw noSuchObject();
                return {
                    metadata: container(
                        `recorded-region-channel-${object.region}-${object.channelId}`,
                        `recorded-region-${object.region}`,
                        channel.name ?? `局 ${channel.channelId}`,
                        channel.count,
                    ),
                    children: [],
                };
            }
            default:
                return null;
        }
    }

    /**
     * BrowseMetadata: 指定したオブジェクト 1 件だけを返す
     * @param object: DlnaObject
     * @param request: DlnaBrowseRequest
     * @return Promise<DlnaBrowseResponse>
     */
    private async browseMetadata(object: DlnaObject, request: BrowseWithFilter): Promise<DlnaBrowseResponse> {
        const catalog = await this.catalog(object, request);
        if (catalog !== null) return pageOf([catalog.metadata], 1);
        let xml: string;
        switch (object.kind) {
            case 'root':
                xml = buildDidlContainer({ id: '0', parentId: '-1', title: ROOT_TITLE, childCount: 2 }, request.selection);
                break;
            case 'all':
                xml = buildDidlContainer({
                    id: 'all',
                    parentId: 'recorded',
                    title: 'すべての録画',
                    childCount: await this.library.countItems({}),
                }, request.selection);
                break;
            case 'series':
                xml = buildDidlContainer({
                    id: 'series',
                    parentId: 'recorded',
                    title: 'シリーズ別',
                    childCount: await this.library.countSeriesFolders(),
                }, request.selection);
                break;
            case 'channel':
                xml = buildDidlContainer({
                    id: 'channel',
                    parentId: 'recorded',
                    title: '局別',
                    childCount: await this.library.countChannelFolders(),
                }, request.selection);
                break;
            case 'series-items': {
                const title = await this.library.findSeriesTitle(object.seriesId);
                if (title === null) throw noSuchObject();
                xml = buildDidlContainer({
                    id: formatSeriesObjectId(object.seriesId),
                    parentId: 'series',
                    title,
                    childCount: await this.library.countItems({ seriesId: object.seriesId }),
                }, request.selection);
                break;
            }
            case 'channel-items': {
                const name = await this.library.findChannelName(object.channelId);
                if (name === undefined) throw noSuchObject();
                xml = buildDidlContainer({
                    id: formatChannelObjectId(object.channelId),
                    parentId: 'channel',
                    title: name ?? `局 ${object.channelId}`,
                    childCount: await this.library.countItems({ channelId: object.channelId }),
                }, request.selection);
                break;
            }
            case 'item': {
                const item = await this.library.findItem(object.videoFileId);
                if (item === null) throw noSuchObject();
                xml = buildItemXml(item, 'all', request.baseUrl, request.selection);
                break;
            }
            default:
                throw noSuchObject();
        }

        return { result: wrapDidl(xml), numberReturned: 1, totalMatches: 1 };
    }

    /**
     * BrowseDirectChildren: 直下の子を StartingIndex / RequestedCount の範囲で返す
     * @param object: DlnaObject
     * @param request: DlnaBrowseRequest
     * @return Promise<DlnaBrowseResponse>
     */
    private async browseChildren(object: DlnaObject, request: BrowseWithFilter): Promise<DlnaBrowseResponse> {
        const start = request.startingIndex;
        const count =
            request.requestedCount === 0
                ? DLNA_BROWSE_MAX_COUNT
                : Math.min(request.requestedCount, DLNA_BROWSE_MAX_COUNT);

        const catalog = await this.catalog(object, request);
        if (catalog !== null) {
            if (object.kind === 'recorded-region-channel') {
                return await this.itemsPage(
                    { channelId: object.channelId }, `recorded-region-channel-${object.region}-${object.channelId}`,
                    start, count, request.baseUrl, request.selection,
                    item => `recorded-region-item-${object.region}-${object.channelId}-${item.videoFileId}`,
                );
            }
            return pageOf(catalog.children.slice(start, start + count), catalog.children.length);
        }
        switch (object.kind) {
            case 'root': {
                const channels = await liveChannels(this.library);
                const children = [
                    buildDidlContainer({ id: 'live', parentId: '0', title: 'ライブ', childCount: sortedGroups(channels).length }, request.selection),
                    buildDidlContainer({ id: 'recorded', parentId: '0', title: '録画', childCount: 4 }, request.selection),
                ];
                return pageOf(children.slice(start, start + count), children.length);
            }
            case 'all':
                return await this.itemsPage({}, 'all', start, count, request.baseUrl, request.selection);
            case 'series': {
                const total = await this.library.countSeriesFolders();
                const folders = await this.library.findSeriesFolderPage(start, count);
                return pageOf(
                    folders.map(folder =>
                        buildDidlContainer({
                            id: formatSeriesObjectId(folder.seriesId),
                            parentId: 'series',
                            title: folder.title,
                            childCount: folder.count,
                        }, request.selection),
                    ),
                    total,
                );
            }
            case 'channel': {
                const total = await this.library.countChannelFolders();
                const folders = await this.library.findChannelFolderPage(start, count);
                return pageOf(
                    folders.map(folder =>
                        buildDidlContainer({
                            id: formatChannelObjectId(folder.channelId),
                            parentId: 'channel',
                            title: folder.name ?? `局 ${folder.channelId}`,
                            childCount: folder.count,
                        }, request.selection),
                    ),
                    total,
                );
            }
            case 'series-items': {
                const title = await this.library.findSeriesTitle(object.seriesId);
                if (title === null) throw noSuchObject();
                return await this.itemsPage(
                    { seriesId: object.seriesId },
                    formatSeriesObjectId(object.seriesId),
                    start,
                    count,
                    request.baseUrl,
                    request.selection,
                );
            }
            case 'channel-items': {
                const name = await this.library.findChannelName(object.channelId);
                if (name === undefined) throw noSuchObject();
                return await this.itemsPage(
                    { channelId: object.channelId },
                    formatChannelObjectId(object.channelId),
                    start,
                    count,
                    request.baseUrl,
                    request.selection,
                );
            }
            case 'item': {
                // 項目 (録画) には子が無い。存在しない項目は 701
                const item = await this.library.findItem(object.videoFileId);
                if (item === null) throw noSuchObject();
                return pageOf([], 0);
            }
        }
        throw noSuchObject();
    }

    /**
     * 録画 (item) の一覧 1 ページを組み立てる
     * @param filter: { seriesId?, channelId? }
     * @param parentId: string
     * @param start: number
     * @param count: number
     * @param baseUrl: string
     * @return Promise<DlnaBrowseResponse>
     */
    private async itemsPage(
        filter: { seriesId?: number; channelId?: number },
        parentId: string,
        start: number,
        count: number,
        baseUrl: string,
        selection: DlnaDidlFilter,
        alias?: (item: DlnaLibraryItem) => string,
    ): Promise<DlnaBrowseResponse> {
        const total = await this.library.countItems(filter);
        const items = await this.library.findItemPage(filter, start, count);
        return pageOf(
            items.map(item => buildItemXml(item, parentId, baseUrl, selection, alias?.(item))),
            total,
        );
    }
}

/**
 * 録画 1 件の DIDL item を組み立てる (リソース URL は baseUrl から作る)
 * @param item: DlnaLibraryItem
 * @param parentId: string
 * @param baseUrl: string
 * @return string
 */
const buildItemXml = (item: DlnaLibraryItem, parentId: string, baseUrl: string, selection: DlnaDidlFilter, aliasId?: string): string => {
    const id = formatItemObjectId(item.videoFileId);
    return buildDidlItem({
        id: aliasId ?? id,
        refId: aliasId === undefined ? undefined : id,
        parentId,
        title: item.name.length > 0 ? item.name : `録画 ${item.videoFileId}`,
        startAt: item.startAt,
        channelName: item.channelName,
        albumArtUri: item.thumbnailId === null ? null : `${baseUrl}/thumb/${item.thumbnailId}`,
        resourceUrl: `${baseUrl}/media/${id}`,
        mimeType: dlnaMimeTypeForPath(item.filePath),
        size: item.size,
        durationMs: item.durationMs,
        width: item.width,
        height: item.height,
    }, selection);
};

/**
 * DIDL 本文と件数から Browse の結果を作る
 * @param children: string[] 子要素の XML
 * @param totalMatches: number
 * @return DlnaBrowseResponse
 */
const pageOf = (children: string[], totalMatches: number): DlnaBrowseResponse => {
    return {
        result: wrapDidl(children.join('')),
        numberReturned: children.length,
        totalMatches,
    };
};

const noSuchObject = (): DlnaSoapFaultError => new DlnaSoapFaultError(DLNA_FAULT.noSuchObject, 'No such object');
