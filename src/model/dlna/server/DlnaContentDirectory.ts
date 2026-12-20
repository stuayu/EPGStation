import IDlnaLibrary, { DlnaLibraryItem } from './IDlnaLibrary';
import IDlnaDtcpSource from './IDlnaDtcpSource';
import { escapeXmlAttribute, escapeXmlText } from './DlnaXml';
import {
    DLNA_RECORDED_TTS_PROTOCOL_INFO,
    buildDidlContainer,
    buildDidlItem,
    buildDidlBroadcast,
    DlnaDidlFilter,
    parseDidlFilter,
    wrapDidl,
} from './DlnaDidl';
import {
    DlnaObject,
    formatChannelObjectId,
    formatItemObjectId,
    formatSeriesObjectId,
    parseDlnaObjectId,
} from './DlnaObjectId';
import { DLNA_FAULT, DlnaSoapFaultError } from './DlnaSoapResponse';
import {
    BrowseChannel,
    channelGroup,
    groupTitle,
    regionKey,
    regionTitle,
    sortedGroups,
    sortedRegions,
    liveChannels,
    recordedRegions,
} from './DlnaBrowseCatalog';
import { createTtsLayout } from './DlnaTtsFile';
import { dlnaMimeTypeForPath, dlnaUriExtensionForPath } from './DlnaMediaType';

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
    private readonly dtcp: IDlnaDtcpSource | undefined;
    /** 診断用: ルートに「診断」フォルダ (項目の形を変えた見本) を出す。テレビが一覧を受け付けない原因の切り分け用 */
    private readonly diagnostic: boolean;
    /** DTCP-IP が使えるときにも、暗号化なしの res を出すか (既定 false)。DTCP-IP が使えないときは、res が無くならないよう常に出す */
    private readonly showUnencrypted: boolean;

    /**
     * @param library: IDlnaLibrary 録画データの読み取り口
     * @param dtcp: IDlnaDtcpSource | undefined DTCP-IP 保護配信 (未設定なら通常の res だけ)
     */
    constructor(library: IDlnaLibrary, dtcp?: IDlnaDtcpSource, diagnostic = false, showUnencrypted = false) {
        this.library = library;
        this.showUnencrypted = showUnencrypted;
        this.dtcp = dtcp;
        this.diagnostic = diagnostic;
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
        // SortCriteria は未対応。多くのクライアント (REGZA 等) は dc:title などの並べ替えを付けて Browse するため、
        // 709 で拒否すると一覧が空になる。指定は無視して固定順 (サーバー側の既定順) で返す。
        const resolved = { ...request, selection: parseDidlFilter(request.filter) };
        const response =
            request.browseFlag === 'BrowseMetadata'
                ? await this.browseMetadata(object, resolved)
                : await this.browseChildren(object, resolved);
        await this.dtcp?.flush();
        return response;
    }

    private liveItem(channel: BrowseChannel, { baseUrl, selection }: BrowseWithFilter): string {
        const group = channelGroup(channel.type);
        const resourceUrl = `${baseUrl}/live/${channel.id}.m2ts`;
        const protocolInfo = this.dtcp?.getLiveProtocolInfo() ?? null;
        let dtcp: { protocolInfo: string; url: string } | undefined;
        if (this.dtcp !== undefined && protocolInfo !== null) {
            // livet-<番号> は sidecar が登録なしで解決する (EPGStation の /live/<番号>.m2ts を暗号化して返す)
            dtcp = { protocolInfo, url: this.dtcp.contentUrl(`livet-${channel.id}`) };
        }
        return buildDidlBroadcast(
            {
                id: `live-item-${channel.id}`,
                parentId: group === 'gr' ? `live-region-${regionKey(channel)}` : `live-type-${group}`,
                title: channel.name,
                resourceUrl,
                dtcp,
                includePlain: dtcp === undefined || this.showUnencrypted,
                objectType: { gr: 'ARIB_TB', bs: 'ARIB_BS', cs: 'ARIB_CS' }[group],
                channelNr: group === 'gr' ? terrestrialChannelNr(channel) : undefined,
                // EPGStation のチャンネル ID は「ネットワーク ID × 100000 + サービス ID」
                networkId: Math.floor(channel.id / 100000),
                serviceId: channel.id % 100000,
            },
            selection,
        );
    }

    private async recordedFolders(selection: DlnaDidlFilter): Promise<string[]> {
        return [
            buildDidlContainer(
                {
                    id: 'all',
                    parentId: 'recorded',
                    title: 'すべての録画',
                    childCount: await this.library.countItems({}),
                },
                selection,
            ),
            buildDidlContainer(
                {
                    id: 'series',
                    parentId: 'recorded',
                    title: 'シリーズ別',
                    childCount: await this.library.countSeriesFolders(),
                },
                selection,
            ),
            buildDidlContainer(
                {
                    id: 'channel',
                    parentId: 'recorded',
                    title: '局別',
                    childCount: await this.library.countChannelFolders(),
                },
                selection,
            ),
            buildDidlContainer(
                {
                    id: 'recorded-regions',
                    parentId: 'recorded',
                    title: '地域別',
                    childCount: (await recordedRegions(this.library)).size,
                },
                selection,
            ),
        ];
    }

    /** Build one small catalog level for both BrowseMetadata and BrowseDirectChildren. */
    private async catalog(
        object: DlnaObject,
        request: BrowseWithFilter,
    ): Promise<{ metadata: string; children: string[] } | null> {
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
                return {
                    metadata: container('recorded', '0', '録画', 4),
                    children: await this.recordedFolders(request.selection),
                };
            case 'live-type': {
                const channels = (await liveChannels(this.library)).filter(c => channelGroup(c.type) === object.group);
                if (channels.length === 0) throw noSuchObject();
                const id = `live-type-${object.group}`;
                const children =
                    object.group === 'gr'
                        ? sortedRegions(channels.map(regionKey)).map(region =>
                              container(
                                  `live-region-${region}`,
                                  id,
                                  regionTitle(region),
                                  channels.filter(c => regionKey(c) === region).length,
                              ),
                          )
                        : channels.map(c => this.liveItem(c, request));
                return { metadata: container(id, 'live', groupTitle(object.group), children.length), children };
            }
            case 'live-region': {
                const channels = (await liveChannels(this.library)).filter(
                    c => channelGroup(c.type) === 'gr' && regionKey(c) === object.region,
                );
                if (channels.length === 0) throw noSuchObject();
                return {
                    metadata: container(
                        `live-region-${object.region}`,
                        'live-type-gr',
                        regionTitle(object.region),
                        channels.length,
                    ),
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
                        container(
                            `recorded-region-${region}`,
                            'recorded-regions',
                            regionTitle(region),
                            (regions.get(region) ?? []).length,
                        ),
                    ),
                };
            }
            case 'recorded-region': {
                const channels = (await recordedRegions(this.library)).get(object.region);
                if (channels === undefined) throw noSuchObject();
                const id = `recorded-region-${object.region}`;
                return {
                    metadata: container(id, 'recorded-regions', regionTitle(object.region), channels.length),
                    children: channels.map(c =>
                        container(
                            `recorded-region-channel-${object.region}-${c.channelId}`,
                            id,
                            c.name ?? `局 ${c.channelId}`,
                            c.count,
                        ),
                    ),
                };
            }
            case 'recorded-region-item': {
                const channel = (await recordedRegions(this.library))
                    .get(object.region)
                    ?.find(c => c.channelId === object.channelId);
                const item = channel === undefined ? null : await this.library.findItem(object.videoFileId);
                if (item === null || item.channelId !== object.channelId) throw noSuchObject();
                const parentId = `recorded-region-channel-${object.region}-${object.channelId}`;
                const id = `recorded-region-item-${object.region}-${object.channelId}-${object.videoFileId}`;
                return {
                    metadata: buildItemXml(
                        item,
                        parentId,
                        request.baseUrl,
                        request.selection,
                        this.dtcp,
                        this.showUnencrypted,
                        id,
                    ),
                    children: [],
                };
            }
            case 'recorded-region-channel': {
                const channel = (await recordedRegions(this.library))
                    .get(object.region)
                    ?.find(c => c.channelId === object.channelId);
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
            case 'diag':
                if (!this.diagnostic) throw noSuchObject();
                xml = buildDidlContainer(
                    { id: 'diag', parentId: '0', title: '診断', childCount: DIAG_VARIANTS.length },
                    request.selection,
                );
                break;
            case 'root':
                xml = buildDidlContainer(
                    { id: '0', parentId: '-1', title: ROOT_TITLE, childCount: this.diagnostic ? 3 : 2 },
                    request.selection,
                );
                break;
            case 'all':
                xml = buildDidlContainer(
                    {
                        id: 'all',
                        parentId: 'recorded',
                        title: 'すべての録画',
                        childCount: await this.library.countItems({}),
                    },
                    request.selection,
                );
                break;
            case 'series':
                xml = buildDidlContainer(
                    {
                        id: 'series',
                        parentId: 'recorded',
                        title: 'シリーズ別',
                        childCount: await this.library.countSeriesFolders(),
                    },
                    request.selection,
                );
                break;
            case 'channel':
                xml = buildDidlContainer(
                    {
                        id: 'channel',
                        parentId: 'recorded',
                        title: '局別',
                        childCount: await this.library.countChannelFolders(),
                    },
                    request.selection,
                );
                break;
            case 'series-items': {
                const title = await this.library.findSeriesTitle(object.seriesId);
                if (title === null) throw noSuchObject();
                xml = buildDidlContainer(
                    {
                        id: formatSeriesObjectId(object.seriesId),
                        parentId: 'series',
                        title,
                        childCount: await this.library.countItems({ seriesId: object.seriesId }),
                    },
                    request.selection,
                );
                break;
            }
            case 'channel-items': {
                const name = await this.library.findChannelName(object.channelId);
                if (name === undefined) throw noSuchObject();
                xml = buildDidlContainer(
                    {
                        id: formatChannelObjectId(object.channelId),
                        parentId: 'channel',
                        title: name ?? `局 ${object.channelId}`,
                        childCount: await this.library.countItems({ channelId: object.channelId }),
                    },
                    request.selection,
                );
                break;
            }
            case 'item': {
                const item = await this.library.findItem(object.videoFileId);
                if (item === null) throw noSuchObject();
                xml = buildItemXml(item, 'all', request.baseUrl, request.selection, this.dtcp, this.showUnencrypted);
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
                    { channelId: object.channelId },
                    `recorded-region-channel-${object.region}-${object.channelId}`,
                    start,
                    count,
                    request.baseUrl,
                    request.selection,
                    item => `recorded-region-item-${object.region}-${object.channelId}-${item.videoFileId}`,
                );
            }
            return pageOf(catalog.children.slice(start, start + count), catalog.children.length);
        }
        switch (object.kind) {
            case 'root': {
                const channels = await liveChannels(this.library);
                const children = [
                    buildDidlContainer(
                        { id: 'live', parentId: '0', title: 'ライブ', childCount: sortedGroups(channels).length },
                        request.selection,
                    ),
                    buildDidlContainer(
                        { id: 'recorded', parentId: '0', title: '録画', childCount: 4 },
                        request.selection,
                    ),
                    ...(this.diagnostic
                        ? [
                              buildDidlContainer(
                                  { id: 'diag', parentId: '0', title: '診断', childCount: DIAG_VARIANTS.length },
                                  request.selection,
                              ),
                          ]
                        : []),
                ];
                return pageOf(children.slice(start, start + count), children.length);
            }
            case 'diag': {
                if (!this.diagnostic) throw noSuchObject();
                const channels = await liveChannels(this.library);
                const channel =
                    channels.find(c => channelGroup(c.type) === 'gr' && regionKey(c) === 'miyagi') ??
                    channels.find(c => channelGroup(c.type) === 'gr') ??
                    channels[0];
                if (channel === undefined) throw noSuchObject();
                const liveUrl = `${request.baseUrl}/live/${channel.id}.ts`;
                const dtcpInfo = this.dtcp?.getProtocolInfo() ?? null;
                const dtcpUrl = this.dtcp?.contentUrl(`live-${channel.id}`) ?? null;
                const items = DIAG_VARIANTS.map((variant, index) =>
                    buildDiagItem(index + 1, variant, channel.name, liveUrl, dtcpInfo, dtcpUrl),
                );
                return pageOf(items.slice(start, start + count), items.length);
            }
            case 'all':
                return await this.itemsPage({}, 'all', start, count, request.baseUrl, request.selection);
            case 'series': {
                const total = await this.library.countSeriesFolders();
                const folders = await this.library.findSeriesFolderPage(start, count);
                return pageOf(
                    folders.map(folder =>
                        buildDidlContainer(
                            {
                                id: formatSeriesObjectId(folder.seriesId),
                                parentId: 'series',
                                title: folder.title,
                                childCount: folder.count,
                            },
                            request.selection,
                        ),
                    ),
                    total,
                );
            }
            case 'channel': {
                const total = await this.library.countChannelFolders();
                const folders = await this.library.findChannelFolderPage(start, count);
                return pageOf(
                    folders.map(folder =>
                        buildDidlContainer(
                            {
                                id: formatChannelObjectId(folder.channelId),
                                parentId: 'channel',
                                title: folder.name ?? `局 ${folder.channelId}`,
                                childCount: folder.count,
                            },
                            request.selection,
                        ),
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
            items.map(item =>
                buildItemXml(item, parentId, baseUrl, selection, this.dtcp, this.showUnencrypted, alias?.(item)),
            ),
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
/** 番組の説明 (概要の後ろに詳細を続ける)。どちらも無ければ null */
const describeItem = (item: DlnaLibraryItem): string | null => {
    const parts = [item.description, item.extended].filter((v): v is string => typeof v === 'string' && v.length > 0);
    return parts.length === 0 ? null : parts.join('\n');
};

const buildItemXml = (
    item: DlnaLibraryItem,
    parentId: string,
    baseUrl: string,
    selection: DlnaDidlFilter,
    source: IDlnaDtcpSource | undefined,
    showUnencrypted: boolean,
    aliasId?: string,
): string => {
    const id = formatItemObjectId(item.videoFileId);
    // TS の録画は、REGZA が一覧に出す条件 (DLNA.ORG_PN) を満たす 192 バイトの TS (.m2ts) として出す。MP4 は従来のまま
    const tts = dlnaMimeTypeForPath(item.filePath) !== 'video/mp4';
    let dtcp: { protocolInfo: string; url: string } | undefined;
    if (tts) {
        const info = source?.getRecordedProtocolInfo() ?? null;
        if (source !== undefined && info !== null) {
            source.trackMedia(id, `${baseUrl}/media/${id}.m2ts`);
            dtcp = { protocolInfo: info, url: source.contentUrl(id) };
        }
    } else {
        const protocolInfo = source?.getProtocolInfo() ?? null;
        if (source !== undefined && protocolInfo !== null) {
            source.track(id, item.filePath);
            dtcp = { protocolInfo, url: source.contentUrl(id) };
        }
    }
    return buildDidlItem(
        {
            id: aliasId ?? id,
            refId: aliasId === undefined ? undefined : id,
            parentId,
            title: item.name.length > 0 ? item.name : `録画 ${item.videoFileId}`,
            startAt: item.startAt,
            channelName: item.channelName,
            description: describeItem(item),
            genre1: item.genre1,
            channelId: item.channelId,
            albumArtUri: item.thumbnailId === null ? null : `${baseUrl}/thumb/${item.thumbnailId}`,
            resourceUrl: `${baseUrl}/media/${id}${tts ? '.m2ts' : dlnaUriExtensionForPath(item.filePath)}`,
            mimeType: dlnaMimeTypeForPath(item.filePath),
            plainProtocolInfo: tts ? DLNA_RECORDED_TTS_PROTOCOL_INFO : undefined,
            includePlain: tts ? dtcp === undefined || showUnencrypted : true,
            dtcpFirst: tts,
            dtcp,
            size: tts ? createTtsLayout(item.size, item.durationMs).virtualSize : item.size,
            durationMs: item.durationMs,
            width: item.width,
            height: item.height,
        },
        selection,
    );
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

/**
 * 地上波の仮想チャンネル番号 (upnp:channelNr)。REGZA は 10 で割って「地デジ0XY」と表示する。
 * X はリモコン番号、Y は枝番 (サービス ID の下位 3 ビット + 1。NHK 総合1 は 031、総合2 は 032)。
 * リモコン番号が無いときは付けない (誤った番号を出さない)
 */
export const terrestrialChannelNr = (channel: BrowseChannel): number | undefined => {
    if (channel.remoteControlKeyId == null || channel.remoteControlKeyId < 1) return undefined;
    const branch = ((channel.id % 100000) % 8) + 1;
    return (channel.remoteControlKeyId * 10 + branch) * 10;
};

const noSuchObject = (): DlnaSoapFaultError => new DlnaSoapFaultError(DLNA_FAULT.noSuchObject, 'No such object');

/**
 * 診断用の見本 (res の protocolInfo の形だけを変えて 1 つのライブ局を並べる)。
 * 第 1 回の結果: video/mpeg:* は一覧に出ず、video/vnd.dlna.mpeg-tts + DLNA.ORG_PN 付きは出た
 */
const DIAG_FLAGS = 'DLNA.ORG_OP=00;DLNA.ORG_CI=0;DLNA.ORG_FLAGS=01110000000000000000000000000000';
const DTCP_LIVE_TAIL = 'DLNA.ORG_PN=DTCP_MPEG_TS_JP_T;DLNA.ORG_CI=1;DLNA.ORG_FLAGS=85110000000000000000000000000000';
// ext: 配信 URL の拡張子 (m2ts は 192 バイトのタイムスタンプ付き TS、ts は 188 バイトの素の TS)
const DIAG_VARIANTS = [
    {
        label: '通常 TTS(m2ts) + PN',
        ext: 'm2ts',
        info: `http-get:*:video/vnd.dlna.mpeg-tts:DLNA.ORG_PN=MPEG_TS_JP_T;${DIAG_FLAGS}`,
    },
    {
        label: '通常 TS + mpeg-tts宣言',
        ext: 'ts',
        info: `http-get:*:video/vnd.dlna.mpeg-tts:DLNA.ORG_PN=MPEG_TS_JP_T;${DIAG_FLAGS}`,
    },
    { label: '通常 TS + mpeg + PN', ext: 'ts', info: `http-get:*:video/mpeg:DLNA.ORG_PN=MPEG_TS_JP_T;${DIAG_FLAGS}` },
    { label: 'DTCP TTS(m2ts)', ext: 'm2ts', dtcp: '"video/vnd.dlna.mpeg-tts"', tail: DTCP_LIVE_TAIL },
    { label: 'DTCP TS + mpeg-tts宣言', ext: 'ts', dtcp: '"video/vnd.dlna.mpeg-tts"', tail: DTCP_LIVE_TAIL },
    { label: 'DTCP TS + mpeg + PN', ext: 'ts', dtcp: 'video/mpeg', tail: DTCP_LIVE_TAIL },
] as const;
type DiagVariant = (typeof DIAG_VARIANTS)[number];

const buildDiagItem = (
    number: number,
    variant: DiagVariant,
    channelName: string,
    liveUrl: string,
    dtcpInfo: string | null,
    dtcpUrl: string | null,
): string => {
    let res = '';
    if ('info' in variant) {
        res = `<res protocolInfo="${escapeXmlAttribute(variant.info)}">${escapeXmlText(liveUrl.replace(/\.ts$/, `.${variant.ext}`))}</res>`;
    } else {
        const hostPort = /DTCP1HOST=([0-9.]+);DTCP1PORT=(\d+)/.exec(dtcpInfo ?? '');
        if (hostPort !== null && dtcpUrl !== null) {
            const info = `http-get:*:application/x-dtcp1;DTCP1HOST=${hostPort[1]};DTCP1PORT=${hostPort[2]};CONTENTFORMAT=${variant.dtcp}:${variant.tail}`;
            const url = variant.ext === 'm2ts' ? dtcpUrl.replace('/dtcp/live-', '/dtcp/livet-') : dtcpUrl;
            res = `<res protocolInfo="${escapeXmlAttribute(info)}">${escapeXmlText(url)}</res>`;
        }
    }
    return (
        `<item id="diag-item-${number}" parentID="diag" restricted="1"><dc:title>${number} ${variant.label} ${escapeXmlText(channelName)}</dc:title>` +
        `<upnp:class>object.item.videoItem</upnp:class><upnp:channelName>${escapeXmlText(channelName)}</upnp:channelName>${res}</item>`
    );
};
