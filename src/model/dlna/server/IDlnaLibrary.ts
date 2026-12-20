import type { Readable } from 'stream';

export interface DlnaLiveChannel {
    id: number;
    name: string;
    type: string;
    region: string;
    /** リモコン番号 (分からなければ null / 省略) */
    remoteControlKeyId?: number | null;
}

/**
 * DLNA で公開する録画 1 件 (実ファイルが存在するものだけが返る)
 */
export interface DlnaLibraryItem {
    videoFileId: number;
    name: string;
    startAt: number;
    durationMs: number;
    channelId?: number;
    channelName: string | null;
    /** 番組情報 (テレビの詳細表示用)。分からなければ省略 / null */
    description?: string | null;
    extended?: string | null;
    /** ARIB の大分類 (0〜15) */
    genre1?: number | null;
    size: number;
    width: number | null;
    height: number | null;
    // 実ファイルの絶対パス (VideoUtil の既存解決で得たもの)
    filePath: string;
    // 録画に紐付くサムネイル (無ければ null)
    thumbnailId: number | null;
}

export interface DlnaLibrarySeriesFolder {
    seriesId: number;
    title: string;
    count: number;
}

export interface DlnaLibraryChannelFolder {
    channelId: number;
    name: string | null;
    count: number;
}

export interface DlnaLibraryItemFilter {
    seriesId?: number;
    channelId?: number;
}

/**
 * DLNA 公開に必要な録画データの読み取り口。
 * DB とファイルシステムの両方を見て、公開してよいものだけを返す。
 * ContentDirectory の論理はこの口だけに依存し、テストでは差し替えて使う
 */
export default interface IDlnaLibrary {
    findLiveChannels?(): Promise<DlnaLiveChannel[]>;
    hasLiveChannel?(id: number): Promise<boolean>;
    openLive?(id: number, signal: AbortSignal): Promise<Readable>;
    /** 録画 (実ファイルあり) を startAt 降順で取得する */
    findItemPage(filter: DlnaLibraryItemFilter, offset: number, limit: number): Promise<DlnaLibraryItem[]>;
    /** findItemPage の件数 (DB 基準。実ファイルの欠落は含む) */
    countItems(filter: DlnaLibraryItemFilter): Promise<number>;
    /** 公開対象の録画 1 件 (対象外・実ファイル無しは null) */
    findItem(videoFileId: number): Promise<DlnaLibraryItem | null>;
    findSeriesFolderPage(offset: number, limit: number): Promise<DlnaLibrarySeriesFolder[]>;
    countSeriesFolders(): Promise<number>;
    /** 公開対象の録画があるシリーズのタイトル (無ければ null) */
    findSeriesTitle(seriesId: number): Promise<string | null>;
    findChannelFolderPage(offset: number, limit: number): Promise<DlnaLibraryChannelFolder[]>;
    countChannelFolders(): Promise<number>;
    /** 公開対象の録画がある局の名前 (局が対象外なら undefined、名前が無ければ null) */
    findChannelName(channelId: number): Promise<string | null | undefined>;
    /** サムネイルの絶対パスと MIME type (対象外なら null) */
    findThumbnail(thumbnailId: number): Promise<{ filePath: string; contentType: string } | null>;
}
