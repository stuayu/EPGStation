import IDlnaLibrary, { DlnaLibraryItem } from './IDlnaLibrary';
import { buildDidlContainer, buildDidlItem, wrapDidl } from './DlnaDidl';
import {
    DlnaObject,
    formatChannelObjectId,
    formatItemObjectId,
    formatSeriesObjectId,
    parseDlnaObjectId,
} from './DlnaObjectId';
import { DLNA_FAULT, DlnaSoapFaultError } from './DlnaSoapResponse';
import { dlnaMimeTypeForPath } from './DlnaMediaType';

/** 1 回の Browse で返す件数の上限 (RequestedCount が 0 のときもこの件数) */
export const DLNA_BROWSE_MAX_COUNT = 200;

export interface DlnaBrowseRequest {
    objectId: string;
    browseFlag: string;
    startingIndex: number;
    requestedCount: number;
    // 応答の URL に使う "http://<host>:<port>" (Host ヘッダーで検証済みの値)
    baseUrl: string;
}

export interface DlnaBrowseResponse {
    result: string;
    numberReturned: number;
    totalMatches: number;
}

const ROOT_TITLE = 'EPGStation';

/**
 * ContentDirectory:1 の Browse 本体。階層は 0 → all / series / channel。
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
        if (request.browseFlag === 'BrowseMetadata') {
            return await this.browseMetadata(object, request);
        }
        if (request.browseFlag === 'BrowseDirectChildren') {
            return await this.browseChildren(object, request);
        }
        throw new DlnaSoapFaultError(DLNA_FAULT.invalidArgs, 'Invalid BrowseFlag');
    }

    /**
     * BrowseMetadata: 指定したオブジェクト 1 件だけを返す
     * @param object: DlnaObject
     * @param request: DlnaBrowseRequest
     * @return Promise<DlnaBrowseResponse>
     */
    private async browseMetadata(object: DlnaObject, request: DlnaBrowseRequest): Promise<DlnaBrowseResponse> {
        let xml: string;
        switch (object.kind) {
            case 'root':
                xml = buildDidlContainer({ id: '0', parentId: '-1', title: ROOT_TITLE, childCount: 3 });
                break;
            case 'all':
                xml = buildDidlContainer({
                    id: 'all',
                    parentId: '0',
                    title: 'すべての録画',
                    childCount: await this.library.countItems({}),
                });
                break;
            case 'series':
                xml = buildDidlContainer({
                    id: 'series',
                    parentId: '0',
                    title: 'シリーズ別',
                    childCount: await this.library.countSeriesFolders(),
                });
                break;
            case 'channel':
                xml = buildDidlContainer({
                    id: 'channel',
                    parentId: '0',
                    title: '局別',
                    childCount: await this.library.countChannelFolders(),
                });
                break;
            case 'series-items': {
                const title = await this.library.findSeriesTitle(object.seriesId);
                if (title === null) throw noSuchObject();
                xml = buildDidlContainer({
                    id: formatSeriesObjectId(object.seriesId),
                    parentId: 'series',
                    title,
                    childCount: await this.library.countItems({ seriesId: object.seriesId }),
                });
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
                });
                break;
            }
            case 'item': {
                const item = await this.library.findItem(object.videoFileId);
                if (item === null) throw noSuchObject();
                xml = buildItemXml(item, 'all', request.baseUrl);
                break;
            }
        }

        return { result: wrapDidl(xml), numberReturned: 1, totalMatches: 1 };
    }

    /**
     * BrowseDirectChildren: 直下の子を StartingIndex / RequestedCount の範囲で返す
     * @param object: DlnaObject
     * @param request: DlnaBrowseRequest
     * @return Promise<DlnaBrowseResponse>
     */
    private async browseChildren(object: DlnaObject, request: DlnaBrowseRequest): Promise<DlnaBrowseResponse> {
        const start = request.startingIndex;
        const count =
            request.requestedCount === 0
                ? DLNA_BROWSE_MAX_COUNT
                : Math.min(request.requestedCount, DLNA_BROWSE_MAX_COUNT);

        switch (object.kind) {
            case 'root': {
                const children = [
                    buildDidlContainer({
                        id: 'all',
                        parentId: '0',
                        title: 'すべての録画',
                        childCount: await this.library.countItems({}),
                    }),
                    buildDidlContainer({
                        id: 'series',
                        parentId: '0',
                        title: 'シリーズ別',
                        childCount: await this.library.countSeriesFolders(),
                    }),
                    buildDidlContainer({
                        id: 'channel',
                        parentId: '0',
                        title: '局別',
                        childCount: await this.library.countChannelFolders(),
                    }),
                ];
                return pageOf(children.slice(start, start + count), children.length);
            }
            case 'all':
                return await this.itemsPage({}, 'all', start, count, request.baseUrl);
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
                        }),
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
                        }),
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
                );
            }
            case 'item': {
                // 項目 (録画) には子が無い。存在しない項目は 701
                const item = await this.library.findItem(object.videoFileId);
                if (item === null) throw noSuchObject();
                return pageOf([], 0);
            }
        }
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
    ): Promise<DlnaBrowseResponse> {
        const total = await this.library.countItems(filter);
        const items = await this.library.findItemPage(filter, start, count);
        return pageOf(
            items.map(item => buildItemXml(item, parentId, baseUrl)),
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
const buildItemXml = (item: DlnaLibraryItem, parentId: string, baseUrl: string): string => {
    const id = formatItemObjectId(item.videoFileId);
    return buildDidlItem({
        id,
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
    });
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
