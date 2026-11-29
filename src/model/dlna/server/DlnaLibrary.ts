import * as fs from 'fs';
import * as path from 'path';
import { inject, injectable } from 'inversify';
import IConfiguration from '../../IConfiguration';
import IRecordedDB, { DlnaVideoFileRow } from '../../db/IRecordedDB';
import IVideoUtil from '../../api/video/IVideoUtil';
import { dlnaImageMimeType } from './DlnaMediaType';
import IDlnaLibrary, {
    DlnaLibraryChannelFolder,
    DlnaLibraryItem,
    DlnaLibraryItemFilter,
    DlnaLibrarySeriesFolder,
} from './IDlnaLibrary';

/**
 * DB の録画行を DLNA 公開用に変換する。公開対象の DB 条件 (録画完了・録画中でない) は RecordedDB 側で絞る。
 * ここでは実ファイルの存在を確かめ、パスを VideoUtil の既存解決だけで作る
 */
@injectable()
export default class DlnaLibrary implements IDlnaLibrary {
    private recordedDB: IRecordedDB;
    private videoUtil: IVideoUtil;
    private config: IConfiguration;

    constructor(
        @inject('IRecordedDB') recordedDB: IRecordedDB,
        @inject('IVideoUtil') videoUtil: IVideoUtil,
        @inject('IConfiguration') config: IConfiguration,
    ) {
        this.recordedDB = recordedDB;
        this.videoUtil = videoUtil;
        this.config = config;
    }

    /**
     * 録画を startAt 降順で取得する (実ファイルの有無は見ない。一覧から抜くと続きの取得位置がずれるため、無いものは再生時に 404 にする)
     * @param filter: DlnaLibraryItemFilter
     * @param offset: number
     * @param limit: number
     * @return Promise<DlnaLibraryItem[]>
     */
    public async findItemPage(
        filter: DlnaLibraryItemFilter,
        offset: number,
        limit: number,
    ): Promise<DlnaLibraryItem[]> {
        const rows = await this.recordedDB.findDlnaVideoFilePage(filter, offset, limit);
        return await this.toItems(rows, false);
    }

    /**
     * 公開対象の録画件数 (DB 基準)
     * @param filter: DlnaLibraryItemFilter
     * @return Promise<number>
     */
    public countItems(filter: DlnaLibraryItemFilter): Promise<number> {
        return this.recordedDB.countDlnaVideoFiles(filter);
    }

    /**
     * 録画 1 件を引く (対象外・実ファイル無しは null)
     * @param videoFileId: number
     * @return Promise<DlnaLibraryItem | null>
     */
    public async findItem(videoFileId: number): Promise<DlnaLibraryItem | null> {
        const row = await this.recordedDB.findDlnaVideoFile(videoFileId);
        if (row === null) return null;
        const items = await this.toItems([row], true);
        return items.length === 0 ? null : items[0];
    }

    /**
     * シリーズ別フォルダを取得する
     * @param offset: number
     * @param limit: number
     * @return Promise<DlnaLibrarySeriesFolder[]>
     */
    public findSeriesFolderPage(offset: number, limit: number): Promise<DlnaLibrarySeriesFolder[]> {
        return this.recordedDB.findDlnaSeriesFolderPage(offset, limit);
    }

    /**
     * シリーズ別フォルダの件数
     * @return Promise<number>
     */
    public countSeriesFolders(): Promise<number> {
        return this.recordedDB.countDlnaSeriesFolders();
    }

    /**
     * シリーズのタイトル (公開対象が無ければ null)
     * @param seriesId: number
     * @return Promise<string | null>
     */
    public findSeriesTitle(seriesId: number): Promise<string | null> {
        return this.recordedDB.findDlnaSeriesFolderTitle(seriesId);
    }

    /**
     * 局別フォルダを取得する
     * @param offset: number
     * @param limit: number
     * @return Promise<DlnaLibraryChannelFolder[]>
     */
    public findChannelFolderPage(offset: number, limit: number): Promise<DlnaLibraryChannelFolder[]> {
        return this.recordedDB.findDlnaChannelFolderPage(offset, limit);
    }

    /**
     * 局別フォルダの件数
     * @return Promise<number>
     */
    public countChannelFolders(): Promise<number> {
        return this.recordedDB.countDlnaChannelFolders();
    }

    /**
     * 局の名前 (対象外は undefined)
     * @param channelId: number
     * @return Promise<string | null | undefined>
     */
    public findChannelName(channelId: number): Promise<string | null | undefined> {
        return this.recordedDB.findDlnaChannelFolderName(channelId);
    }

    /**
     * サムネイルの絶対パスと MIME type (対象外は null)
     * @param thumbnailId: number
     * @return Promise<{ filePath: string; contentType: string } | null>
     */
    public async findThumbnail(thumbnailId: number): Promise<{ filePath: string; contentType: string } | null> {
        const row = await this.recordedDB.findDlnaThumbnail(thumbnailId);
        if (row === null) return null;
        const config = this.config.getConfig();
        return {
            filePath: path.join(config.thumbnailStorageRoot || config.thumbnail, row.filePath),
            contentType: dlnaImageMimeType(row.format),
        };
    }

    /**
     * DB の行に絶対パスを付ける
     * @param rows: DlnaVideoFileRow[]
     * @param checkFile: boolean 実ファイルが無いものを除くか
     * @return Promise<DlnaLibraryItem[]>
     */
    private async toItems(rows: DlnaVideoFileRow[], checkFile: boolean): Promise<DlnaLibraryItem[]> {
        const items: DlnaLibraryItem[] = [];
        for (const row of rows) {
            const parentDir = this.videoUtil.getParentDirPath(row.parentDirectoryName);
            if (parentDir === null && checkFile === true) continue;
            const filePath = path.join(parentDir ?? '', row.filePath);
            if (checkFile === true && (await isRegularFile(filePath)) === false) continue;
            items.push({
                videoFileId: row.videoFileId,
                name: row.name,
                startAt: row.startAt,
                durationMs: row.durationMs,
                channelName: row.channelName,
                size: row.size,
                width: row.width,
                height: row.height,
                filePath,
                thumbnailId: row.thumbnailId,
            });
        }
        return items;
    }
}

/**
 * 通常ファイルとして存在するか (例外は false)
 * @param filePath: string
 * @return Promise<boolean>
 */
const isRegularFile = async (filePath: string): Promise<boolean> => {
    try {
        return (await fs.promises.stat(filePath)).isFile();
    } catch {
        return false;
    }
};
