import fs from 'fs';
import path from 'path';
import { inject, injectable } from 'inversify';
import * as apid from '../../../../api';
import Capture from '../../../db/entities/Capture';
import { readCaptureExif } from '../../../util/CaptureExifUtil';
import { getMirakurunProgramId } from '../schedule/EitOnAirResolver';
import ICaptureDB, { CaptureAlbumRow } from '../../db/ICaptureDB';
import ILogger from '../../ILogger';
import ILoggerModel from '../../ILoggerModel';
import { mapCaptureMetadata, CaptureMetadataFields } from '../../capture/CaptureMetadataMapper';
import {
    CAPTURE_MAX_BYTES,
    buildCaptureStoredName,
    computeCaptureSha256,
    inspectCaptureImage,
} from '../../capture/CaptureImageInspector';
import ICaptureStorage from '../../capture/ICaptureStorage';
import ICaptureThumbnailModel, { CaptureThumbnailTarget } from '../../capture/ICaptureThumbnailModel';
import { ALBUM_KEY_SEPARATOR } from '../../capture/CaptureAlbumUtil';
import {
    isCaptureOwnedBy,
    normalizeCaptionText,
    normalizeCaptureSearchCondition,
    normalizeCaptureTags,
    toCaptureItem,
} from '../../capture/CaptureOptionUtil';
import ICaptureApiModel from './ICaptureApiModel';

// 撮影位置を確定できる許容差 (録画の開始時刻どうしの差、ms)
const RECORDING_START_TOLERANCE_MS = 10 * 1000;

interface NewCaptureInput {
    filePath: string;
    sha256: string;
    info: { width: number | null; height: number | null; mimeType: 'image/jpeg' | 'image/png' };
    size: number;
    meta: CaptureMetadataFields;
    captionText: string | null;
    userId: number | null;
}

@injectable()
export default class CaptureApiModel implements ICaptureApiModel {
    private readonly log: ILogger;

    constructor(
        @inject('ILoggerModel') logger: ILoggerModel,
        @inject('ICaptureDB') private readonly db: ICaptureDB,
        @inject('ICaptureStorage') private readonly storage: ICaptureStorage,
        @inject('ICaptureThumbnailModel') private readonly thumbnail: ICaptureThumbnailModel,
    ) {
        this.log = logger.getLogger();
    }

    public async upload(
        userId: number | null,
        bytes: Uint8Array,
        option: { captionText: string | null },
    ): Promise<apid.CaptureUploadResult> {
        if (bytes.length > CAPTURE_MAX_BYTES) throw new Error('CaptureTooLarge');
        const info = inspectCaptureImage(bytes);
        if (info === null) throw new Error('CaptureUnsupportedImage');

        const sha256 = computeCaptureSha256(bytes);
        const existing = await this.db.findBySha256(sha256);
        if (existing !== null) return await this.resultForExisting(userId, existing);

        const meta = mapCaptureMetadata(readCaptureExif(bytes), Date.now());
        const captionText = normalizeCaptionText(option.captionText);
        const filePath = await this.storage.saveImage(bytes, buildCaptureStoredName(sha256, info.extension));
        const capture = this.createEntity({ filePath, sha256, info, size: bytes.length, meta, captionText, userId });

        try {
            const id = await this.db.insertCapture(capture, []);
            const saved = await this.db.findById(id);
            if (saved === null) throw new Error('CaptureInsertFailed');

            return { capture: toCaptureItem(saved, []), isNew: true };
        } catch (err) {
            // 同時に同じ画像が登録された場合は既存のものを返す
            const again = await this.db.findBySha256(sha256);
            if (again !== null) return await this.resultForExisting(userId, again);
            throw err;
        }
    }

    public async search(userId: number | null, option: apid.CaptureListOption): Promise<apid.CaptureListResult> {
        const condition = normalizeCaptureSearchCondition(option);
        const { items, total } = await this.db.search(userId, condition);
        const tagMap = await this.db.findTagsByCaptureIds(items.map(item => item.id));

        return {
            total,
            offset: condition.offset,
            limit: condition.limit,
            items: items.map(item => toCaptureItem(item, tagMap.get(item.id) ?? [])),
        };
    }

    public async getItem(userId: number | null, id: apid.CaptureId): Promise<apid.CaptureItem> {
        const capture = await this.findOwned(userId, id);

        return toCaptureItem(capture, await this.db.findTags(id));
    }

    public async getFileTarget(
        userId: number | null,
        id: apid.CaptureId,
    ): Promise<{ filePath: string; mimeType: string }> {
        const capture = await this.findOwned(userId, id);
        const filePath = this.storage.resolveFilePath(capture.filePath);
        if (filePath === null || (await this.isRegularFile(filePath)) === false) throw new Error('CaptureFileIsNull');

        return { filePath, mimeType: capture.mimeType };
    }

    public async getThumbnailTarget(userId: number | null, id: apid.CaptureId): Promise<CaptureThumbnailTarget> {
        const capture = await this.findOwned(userId, id);

        return await this.thumbnail.getThumbnail({
            sha256: capture.sha256,
            filePath: capture.filePath,
            mimeType: capture.mimeType,
        });
    }

    public async update(
        userId: number | null,
        id: apid.CaptureId,
        option: apid.CaptureUpdateOption,
    ): Promise<apid.CaptureItem> {
        await this.findOwned(userId, id);
        const tags = Array.isArray(option.tags) ? normalizeCaptureTags(option.tags) : null;
        if (typeof option.favorite === 'boolean') await this.db.updateFavorite(id, option.favorite);
        if (tags !== null) await this.db.replaceTags(id, tags);

        return await this.getItem(userId, id);
    }

    public async delete(userId: number | null, id: apid.CaptureId): Promise<void> {
        const capture = await this.findOwned(userId, id);
        await this.db.deleteCapture(id);
        // DB の行を先に消す。画像の削除に失敗しても一覧からは消えている
        await this.storage.removeImage(capture.filePath);
        await this.storage.removeImage(path.join('.thumbnails', `${capture.sha256}.jpg`)).catch(() => undefined);
    }

    public async getAlbums(userId: number | null, by: apid.CaptureAlbumBy): Promise<apid.CaptureAlbumItems> {
        return { items: buildCaptureAlbums(await this.db.findAlbumRows(userId), by) };
    }

    public async getWatchTarget(userId: number | null, id: apid.CaptureId): Promise<apid.CaptureWatchTarget | null> {
        const capture = await this.findOwned(userId, id);
        const position = capture.playbackPosition === null ? null : Number(capture.playbackPosition);
        const validPosition =
            position !== null && Number.isFinite(position) === true && position >= 0 ? position : null;

        // 1. 撮影時に録画 id が分かっていた (録画の再生位置がそのまま使える)
        if (capture.recordedId !== null) {
            const videoFileId = await this.db.findRecordedVideoFileId(capture.recordedId);
            if (typeof videoFileId === 'number') {
                return {
                    recordedId: capture.recordedId,
                    videoFileId,
                    playbackPosition: validPosition,
                    matchedBy: 'capture',
                };
            }
        }

        // 2. 放送の program id (局・サービス・イベント) で同じ放送の録画を探す
        if (
            capture.networkId !== null &&
            capture.serviceId !== null &&
            capture.eventId !== null &&
            capture.eventId >= 0
        ) {
            const programId = getMirakurunProgramId(capture.networkId, capture.serviceId, capture.eventId);
            const recorded = await this.db.findRecordedByProgramId(programId);
            if (recorded !== null) {
                const videoFileId = await this.db.findRecordedVideoFileId(recorded.recordedId);
                if (typeof videoFileId === 'number') {
                    // 位置は「撮影時の録画開始時刻 = 撮影時刻 - 再生位置」が一致する録画のときだけ確定とみなす
                    const originAt = Number(capture.capturedAt) - (validPosition ?? 0) * 1000;
                    const confirmed =
                        validPosition !== null && Math.abs(recorded.startAt - originAt) <= RECORDING_START_TOLERANCE_MS;

                    return {
                        recordedId: recorded.recordedId,
                        videoFileId,
                        playbackPosition: confirmed ? validPosition : null,
                        matchedBy: 'program',
                    };
                }
            }
        }

        return null;
    }

    public async rebuild(userId: number | null): Promise<apid.CaptureRebuildResult> {
        const result: apid.CaptureRebuildResult = { scanned: 0, added: 0, skipped: 0, failed: 0 };
        for await (const entry of this.storage.scanImages()) {
            result.scanned++;
            try {
                if (entry.size > CAPTURE_MAX_BYTES) {
                    result.failed++;
                    continue;
                }
                const bytes = new Uint8Array(await fs.promises.readFile(entry.absolutePath));
                const info = inspectCaptureImage(bytes);
                if (info === null) {
                    result.failed++;
                    continue;
                }
                const sha256 = computeCaptureSha256(bytes);
                if ((await this.db.findBySha256(sha256)) !== null) {
                    result.skipped++;
                    continue;
                }
                const meta = mapCaptureMetadata(readCaptureExif(bytes), Math.trunc(entry.mtimeMs));
                const capture = this.createEntity({
                    // DB 上の区切りは / に揃える (パス解決は OS の path 関数で行う)
                    filePath: entry.relativePath.split(path.sep).join('/'),
                    sha256,
                    info,
                    size: bytes.length,
                    meta,
                    captionText: null,
                    userId,
                });
                await this.db.insertCapture(capture, []);
                result.added++;
            } catch (err) {
                result.failed++;
                this.log.system.warn(`capture rebuild skipped: ${entry.relativePath}`);
                this.log.system.warn(err);
            }
        }

        return result;
    }

    /**
     * 所有者を確かめて 1 件取得する。他人のものは存在しないものとして扱う
     * @param userId: number | null
     * @param id: apid.CaptureId
     * @return Promise<Capture>
     */
    private async findOwned(userId: number | null, id: apid.CaptureId): Promise<Capture> {
        const capture = await this.db.findById(id);
        if (capture === null || isCaptureOwnedBy(capture.userId, userId) === false) throw new Error('CaptureIsNull');

        return capture;
    }

    /**
     * 既存の画像を返す。所有者が別なら内容を明かさず CaptureAlreadyExists
     * @param userId: number | null
     * @param existing: Capture
     * @return Promise<apid.CaptureUploadResult>
     */
    private async resultForExisting(userId: number | null, existing: Capture): Promise<apid.CaptureUploadResult> {
        if (isCaptureOwnedBy(existing.userId, userId) === false) throw new Error('CaptureAlreadyExists');
        const tags = await this.db.findTags(existing.id);

        return { capture: toCaptureItem(existing, tags), isNew: false };
    }

    private async isRegularFile(filePath: string): Promise<boolean> {
        try {
            return (await fs.promises.stat(filePath)).isFile();
        } catch {
            return false;
        }
    }

    private createEntity(input: NewCaptureInput): Capture {
        const meta = input.meta;
        const capture = new Capture();
        capture.filePath = input.filePath;
        capture.sha256 = input.sha256;
        capture.width = input.info.width;
        capture.height = input.info.height;
        capture.size = input.size;
        capture.mimeType = input.info.mimeType;
        capture.capturedAt = meta.capturedAt;
        capture.broadcastAt = meta.broadcastAt;
        capture.networkId = meta.networkId;
        capture.serviceId = meta.serviceId;
        capture.eventId = meta.eventId;
        capture.channelName = meta.channelName;
        capture.title = meta.title;
        capture.episodeTitle = meta.episodeTitle;
        capture.seriesTitle = meta.seriesTitle;
        capture.episodeNumber = meta.episodeNumber;
        capture.recordedId = null;
        capture.videoFileId = null;
        capture.playbackPosition = meta.playbackPosition;
        capture.isCaptionComposited = meta.isCaptionComposited;
        capture.isCommentComposited = meta.isCommentComposited;
        capture.isSuperimposeComposited = meta.isSuperimposeComposited;
        capture.captionText = input.captionText;
        capture.favorite = false;
        capture.source = meta.source;
        capture.userId = input.userId;
        capture.createdAt = Date.now();

        return capture;
    }
}

/**
 * アルバムを集計する。キーが無い行 (シリーズ名や話数が無い) は対象外。新しい撮影順に並べる
 * @param rows: CaptureAlbumRow[]
 * @param by: apid.CaptureAlbumBy
 * @return apid.CaptureAlbumItem[]
 */
export const buildCaptureAlbums = (rows: CaptureAlbumRow[], by: apid.CaptureAlbumBy): apid.CaptureAlbumItem[] => {
    const groups = new Map<string, apid.CaptureAlbumItem>();
    for (const row of rows) {
        const album = toAlbumKey(row, by);
        if (album === null) continue;
        const current = groups.get(album.key);
        if (current === undefined) {
            groups.set(album.key, {
                ...album.item,
                count: 1,
                coverCaptureId: row.id,
                latestCapturedAt: row.capturedAt,
            });
            continue;
        }
        current.count++;
        if (row.capturedAt > current.latestCapturedAt) {
            current.latestCapturedAt = row.capturedAt;
            current.coverCaptureId = row.id;
        }
    }

    return [...groups.values()].sort((a, b) => b.latestCapturedAt - a.latestCapturedAt);
};

type AlbumItemBase = Omit<apid.CaptureAlbumItem, 'count' | 'coverCaptureId' | 'latestCapturedAt'>;

const toAlbumKey = (row: CaptureAlbumRow, by: apid.CaptureAlbumBy): { key: string; item: AlbumItemBase } | null => {
    if (by === 'series' && row.seriesTitle !== null) {
        return {
            key: row.seriesTitle,
            item: { by, label: row.seriesTitle, seriesTitle: row.seriesTitle, title: null, episodeNumber: null },
        };
    }
    if (by === 'program' && row.title !== null) {
        return {
            key: row.title,
            item: { by, label: row.title, seriesTitle: null, title: row.title, episodeNumber: null },
        };
    }
    if (by === 'episode' && row.seriesTitle !== null && row.episodeNumber !== null) {
        return {
            key: `${row.seriesTitle}${ALBUM_KEY_SEPARATOR}${row.episodeNumber}`,
            item: {
                by,
                label: `${row.seriesTitle} 第${row.episodeNumber}話`,
                seriesTitle: row.seriesTitle,
                title: null,
                episodeNumber: row.episodeNumber,
            },
        };
    }

    return null;
};
