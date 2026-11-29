import { inject, injectable } from 'inversify';
import * as apid from '../../../api';
import Capture from '../../db/entities/Capture';
import CaptureTag from '../../db/entities/CaptureTag';
import Recorded from '../../db/entities/Recorded';
import VideoFile from '../../db/entities/VideoFile';
import ICaptureDB, { CaptureAlbumRow, CaptureSearchCondition } from './ICaptureDB';
import IDBOperator from './IDBOperator';

// LIKE の特殊文字を "!" でエスケープする (ESCAPE '!' は sqlite / mysql の両方で有効な 1 文字)
const LIKE_ESCAPE_CHAR = '!';
const escapeLikeValue = (value: string): string => value.replace(/[!%_]/gu, match => `${LIKE_ESCAPE_CHAR}${match}`);

const SORT_COLUMNS: Record<apid.CaptureSortKey, string> = {
    capturedAt: 'capture.capturedAt',
    broadcastAt: 'capture.broadcastAt',
    playbackPosition: 'capture.playbackPosition',
};

@injectable()
export default class CaptureDB implements ICaptureDB {
    constructor(@inject('IDBOperator') private readonly op: IDBOperator) {}

    public async findById(id: apid.CaptureId): Promise<Capture | null> {
        const c = await this.op.getConnection();

        return await c.getRepository(Capture).findOne({ where: { id } });
    }

    public async findBySha256(sha256: string): Promise<Capture | null> {
        const c = await this.op.getConnection();

        return await c.getRepository(Capture).findOne({ where: { sha256 } });
    }

    public async findTags(captureId: apid.CaptureId): Promise<string[]> {
        const c = await this.op.getConnection();
        const rows = await c.getRepository(CaptureTag).find({ where: { captureId }, order: { tag: 'ASC' } });

        return rows.map(row => row.tag);
    }

    public async findTagsByCaptureIds(captureIds: apid.CaptureId[]): Promise<Map<apid.CaptureId, string[]>> {
        const result = new Map<apid.CaptureId, string[]>();
        if (captureIds.length === 0) return result;
        const c = await this.op.getConnection();
        // IN の要素数を抑えるため 500 件ずつ取得する
        for (let i = 0; i < captureIds.length; i += 500) {
            const chunk = captureIds.slice(i, i + 500);
            const rows = await c
                .getRepository(CaptureTag)
                .createQueryBuilder('tag')
                .where('tag.captureId IN (:...ids)', { ids: chunk })
                .orderBy('tag.tag', 'ASC')
                .getMany();
            for (const row of rows) {
                const list = result.get(row.captureId) ?? [];
                list.push(row.tag);
                result.set(row.captureId, list);
            }
        }

        return result;
    }

    public async insertCapture(capture: Capture, tags: string[]): Promise<apid.CaptureId> {
        const c = await this.op.getConnection();

        return await c.transaction(async manager => {
            const saved = await manager.getRepository(Capture).save(capture);
            const uniqueTags = [...new Set(tags)];
            for (const tag of uniqueTags) {
                await manager.getRepository(CaptureTag).insert({ captureId: saved.id, tag });
            }

            return saved.id;
        });
    }

    public async updateFavorite(id: apid.CaptureId, favorite: boolean): Promise<void> {
        const c = await this.op.getConnection();
        await c.getRepository(Capture).update({ id }, { favorite });
    }

    public async replaceTags(captureId: apid.CaptureId, tags: string[]): Promise<void> {
        const c = await this.op.getConnection();
        await c.transaction(async manager => {
            await manager.getRepository(CaptureTag).delete({ captureId });
            for (const tag of [...new Set(tags)]) {
                await manager.getRepository(CaptureTag).insert({ captureId, tag });
            }
        });
    }

    public async deleteCapture(id: apid.CaptureId): Promise<void> {
        const c = await this.op.getConnection();
        await c.transaction(async manager => {
            await manager.getRepository(CaptureTag).delete({ captureId: id });
            await manager.getRepository(Capture).delete({ id });
        });
    }

    public async search(
        userId: number | null,
        condition: CaptureSearchCondition,
    ): Promise<{ items: Capture[]; total: number }> {
        const c = await this.op.getConnection();
        const like = this.op.getLikeStr(false);
        const qb = c.getRepository(Capture).createQueryBuilder('capture');

        if (userId === null) {
            qb.where('capture.userId IS NULL');
        } else {
            qb.where('capture.userId = :userId', { userId });
        }

        const containsParam = (value: string): string => `%${escapeLikeValue(value)}%`;
        if (typeof condition.title === 'string' && condition.title.length > 0) {
            qb.andWhere(`capture.title ${like} :title ESCAPE '${LIKE_ESCAPE_CHAR}'`, {
                title: containsParam(condition.title),
            });
        }
        if (typeof condition.titleExact === 'string') {
            qb.andWhere('capture.title = :titleExact', { titleExact: condition.titleExact });
        }
        if (typeof condition.seriesTitle === 'string' && condition.seriesTitle.length > 0) {
            qb.andWhere(`capture.seriesTitle ${like} :seriesTitle ESCAPE '${LIKE_ESCAPE_CHAR}'`, {
                seriesTitle: containsParam(condition.seriesTitle),
            });
        }
        if (typeof condition.seriesTitleExact === 'string') {
            qb.andWhere('capture.seriesTitle = :seriesTitleExact', { seriesTitleExact: condition.seriesTitleExact });
        }
        if (typeof condition.episodeNumber === 'number') {
            qb.andWhere('capture.episodeNumber = :episodeNumber', { episodeNumber: condition.episodeNumber });
        }
        if (typeof condition.channelName === 'string' && condition.channelName.length > 0) {
            qb.andWhere(`capture.channelName ${like} :channelName ESCAPE '${LIKE_ESCAPE_CHAR}'`, {
                channelName: containsParam(condition.channelName),
            });
        }
        if (typeof condition.captionText === 'string' && condition.captionText.length > 0) {
            qb.andWhere(`capture.captionText ${like} :captionText ESCAPE '${LIKE_ESCAPE_CHAR}'`, {
                captionText: containsParam(condition.captionText),
            });
        }
        if (typeof condition.tag === 'string' && condition.tag.length > 0) {
            qb.andWhere('capture.id IN (SELECT ct.captureId FROM capture_tag ct WHERE ct.tag = :tag)', {
                tag: condition.tag,
            });
        }
        if (condition.favorite === true) {
            qb.andWhere('capture.favorite = :favorite', { favorite: this.op.convertBoolean(true) });
        }
        if (typeof condition.capturedFrom === 'number') {
            qb.andWhere('capture.capturedAt >= :capturedFrom', { capturedFrom: condition.capturedFrom });
        }
        if (typeof condition.capturedTo === 'number') {
            qb.andWhere('capture.capturedAt <= :capturedTo', { capturedTo: condition.capturedTo });
        }
        if (typeof condition.broadcastFrom === 'number') {
            qb.andWhere('capture.broadcastAt >= :broadcastFrom', { broadcastFrom: condition.broadcastFrom });
        }
        if (typeof condition.broadcastTo === 'number') {
            qb.andWhere('capture.broadcastAt <= :broadcastTo', { broadcastTo: condition.broadcastTo });
        }

        const column = SORT_COLUMNS[condition.sort];
        const direction = condition.order === 'asc' ? 'ASC' : 'DESC';
        qb.orderBy(column, direction).addOrderBy('capture.id', direction);

        const [items, total] = await qb.skip(condition.offset).take(condition.limit).getManyAndCount();

        return { items, total };
    }

    public async findAlbumRows(userId: number | null): Promise<CaptureAlbumRow[]> {
        const c = await this.op.getConnection();
        const qb = c
            .getRepository(Capture)
            .createQueryBuilder('capture')
            .select([
                'capture.id',
                'capture.seriesTitle',
                'capture.title',
                'capture.episodeNumber',
                'capture.capturedAt',
            ]);
        if (userId === null) {
            qb.where('capture.userId IS NULL');
        } else {
            qb.where('capture.userId = :userId', { userId });
        }

        const rows = await qb.getMany();

        return rows.map(row => ({
            id: row.id,
            seriesTitle: row.seriesTitle,
            title: row.title,
            episodeNumber: row.episodeNumber,
            capturedAt: Number(row.capturedAt),
        }));
    }

    public async findRecordedByProgramId(
        programId: number,
    ): Promise<{ recordedId: apid.RecordedId; startAt: number } | null> {
        const c = await this.op.getConnection();
        // 同じ放送を複数回録った場合は新しい録画を優先する
        const recorded = await c
            .getRepository(Recorded)
            .createQueryBuilder('recorded')
            .where('recorded.programId = :programId', { programId })
            .orderBy('recorded.id', 'DESC')
            .getOne();

        return recorded === null ? null : { recordedId: recorded.id, startAt: Number(recorded.startAt) };
    }

    public async findRecordedVideoFileId(recordedId: apid.RecordedId): Promise<apid.VideoFileId | null | undefined> {
        const c = await this.op.getConnection();
        const recorded = await c.getRepository(Recorded).findOne({ where: { id: recordedId } });
        if (recorded === null) return undefined;
        const videoFile = await c.getRepository(VideoFile).findOne({ where: { recordedId }, order: { id: 'ASC' } });

        return videoFile?.id ?? null;
    }
}
