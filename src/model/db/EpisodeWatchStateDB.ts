import { inject, injectable } from 'inversify';
import { In, IsNull } from 'typeorm';
import EpisodeWatchState from '../../db/entities/EpisodeWatchState';
import RecordedSeriesLink from '../../db/entities/RecordedSeriesLink';
import Series from '../../db/entities/Series';
import SeriesEpisode from '../../db/entities/SeriesEpisode';
import WatchHistory from '../../db/entities/WatchHistory';
import IDBOperator from './IDBOperator';
import IEpisodeWatchStateDB, { EpisodeHistoryRow, UpsertEpisodeWatchStateOption } from './IEpisodeWatchStateDB';
import { databaseColumns } from './databaseColumns';

@injectable()
export default class EpisodeWatchStateDB implements IEpisodeWatchStateDB {
    // IN 句のバインド変数上限 (SQLite は既定 999) を超えないように分割する単位
    private static readonly CHUNK_SIZE = 500;

    constructor(@inject('IDBOperator') private readonly op: IDBOperator) {}

    public async findEpisodesBySeriesId(seriesId: number): Promise<SeriesEpisode[]> {
        const c = await this.op.getConnection();
        return await c.getRepository(SeriesEpisode).find({ where: { seriesId } });
    }

    public async findEpisodesByIds(ids: number[]): Promise<SeriesEpisode[]> {
        if (ids.length === 0) return [];
        const c = await this.op.getConnection();
        const result: SeriesEpisode[] = [];
        for (const chunk of EpisodeWatchStateDB.chunks(ids)) {
            result.push(...(await c.getRepository(SeriesEpisode).find({ where: { id: In(chunk) } })));
        }

        return result;
    }

    public async findHistoryRows(seriesId: number | null): Promise<EpisodeHistoryRow[]> {
        const c = await this.op.getConnection();
        let qb = c
            .getRepository(RecordedSeriesLink)
            .createQueryBuilder('l')
            .innerJoin(WatchHistory, 'w', 'w.recordedId = l.recordedId')
            .where('l.episodeId IS NOT NULL')
            .select('l.episodeId', 'episodeId')
            .addSelect('l.seriesId', 'seriesId')
            .addSelect('l.recordedId', 'recordedId')
            .addSelect('w.videoFileId', 'videoFileId')
            .addSelect('w.status', 'status')
            .addSelect('w.position', 'position')
            .addSelect('w.duration', 'duration')
            .addSelect('w.updatedAt', 'updatedAt');
        if (seriesId !== null) qb = qb.andWhere('l.seriesId = :seriesId', { seriesId });
        const rows = await qb.getRawMany<{
            episodeId: number | string;
            seriesId: number | string;
            recordedId: number | string;
            videoFileId: number | string;
            status: EpisodeHistoryRow['status'];
            position: number | string;
            duration: number | string;
            updatedAt: number | string;
        }>();

        return rows.map(row => ({
            episodeId: Number(row.episodeId),
            seriesId: Number(row.seriesId),
            recordedId: Number(row.recordedId),
            videoFileId: Number(row.videoFileId),
            status: row.status,
            position: Number(row.position),
            duration: Number(row.duration),
            updatedAt: Number(row.updatedAt),
        }));
    }

    public async findManualStates(userId: number | null, episodeIds: number[] | null): Promise<EpisodeWatchState[]> {
        const c = await this.op.getConnection();
        const repo = c.getRepository(EpisodeWatchState);
        const owner = userId === null ? IsNull() : userId;
        if (episodeIds === null) return await repo.find({ where: { userId: owner } });
        const result: EpisodeWatchState[] = [];
        for (const chunk of EpisodeWatchStateDB.chunks(episodeIds)) {
            result.push(...(await repo.find({ where: { userId: owner, episodeId: In(chunk) } })));
        }

        return result;
    }

    public async upsertManual(o: UpsertEpisodeWatchStateOption): Promise<EpisodeWatchState> {
        const c = await this.op.getConnection();
        const repo = c.getRepository(EpisodeWatchState);
        const ownerKey = o.userId === null ? '' : String(o.userId);
        await repo
            .createQueryBuilder()
            .insert()
            .values({
                episodeId: o.episodeId,
                userId: o.userId,
                ownerKey,
                status: o.status,
                manual: true,
                updatedAt: o.now,
            })
            .orUpdate(
                databaseColumns(c, EpisodeWatchState, ['userId', 'status', 'manual', 'updatedAt']),
                databaseColumns(c, EpisodeWatchState, ['episodeId', 'ownerKey']),
            )
            .execute();

        const saved = await repo.findOne({
            where: { episodeId: o.episodeId, userId: o.userId === null ? IsNull() : o.userId },
            order: { updatedAt: 'DESC', id: 'DESC' },
        });
        if (saved === null) throw new Error('EpisodeWatchStateUpsertFailed');
        return saved;
    }

    public async findSeriesTitles(ids: number[]): Promise<{ id: number; title: string | null }[]> {
        if (ids.length === 0) return [];
        const c = await this.op.getConnection();
        const result: { id: number; title: string | null }[] = [];
        for (const chunk of EpisodeWatchStateDB.chunks(ids)) {
            const rows = await c
                .getRepository(Series)
                .find({ where: { id: In(chunk) }, select: { id: true, title: true } });
            result.push(...rows.map(row => ({ id: row.id, title: row.title ?? null })));
        }

        return result;
    }

    private static chunks<T>(values: T[]): T[][] {
        const result: T[][] = [];
        for (let i = 0; i < values.length; i += EpisodeWatchStateDB.CHUNK_SIZE) {
            result.push(values.slice(i, i + EpisodeWatchStateDB.CHUNK_SIZE));
        }

        return result;
    }
}
