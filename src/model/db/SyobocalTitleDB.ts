import Series from '../../db/entities/Series';
import SeriesEpisode from '../../db/entities/SeriesEpisode';
import RecordedSeriesLink from '../../db/entities/RecordedSeriesLink';
import { canRefreshSyobocalEpisodeTitle } from '../series/SyobocalEpisodeTitleProof';
import { inject, injectable } from 'inversify';
import { EntityManager, In } from 'typeorm';
import SyobocalTitle from '../../db/entities/SyobocalTitle';
import SyobocalTitleAlias from '../../db/entities/SyobocalTitleAlias';
import SyobocalTitleEpisode from '../../db/entities/SyobocalTitleEpisode';
import IDBOperator from './IDBOperator';
import ISyobocalTitleDB, {
    SyobocalTitleAliasRecord,
    SyobocalTitleEpisodeRecord,
    SyobocalTitleSeasonRecord,
    SyobocalTitleUpsert,
} from './ISyobocalTitleDB';
import { databaseColumns } from './databaseColumns';

@injectable()
export default class SyobocalTitleDB implements ISyobocalTitleDB {
    // 1 回の INSERT にまとめる行数。SQLite の変数上限 (999) に掛からないよう小さめにする
    private static readonly INSERT_CHUNK_SIZE = 200;
    // TID の IN 句にまとめる件数
    private static readonly DELETE_CHUNK_SIZE = 200;

    constructor(@inject('IDBOperator') private op: IDBOperator) {}

    public async bulkUpsert(values: SyobocalTitleUpsert[]): Promise<void> {
        if (values.length === 0) return;
        const connection = await this.op.getConnection();
        // タイトル・別名・サブタイトルを同じトランザクションで更新する。
        await connection.transaction(async manager => {
            const incoming = new Map<number, SyobocalTitleUpsert>();
            for (const value of values) {
                const current = incoming.get(value.title.tid);
                if (!current || (value.title.lastUpdate ?? '') >= (current.title.lastUpdate ?? '')) {
                    incoming.set(value.title.tid, value);
                }
            }
            const tids = [...incoming.keys()];
            const newEpisodes: SyobocalTitleEpisodeRecord[] = [];
            for (let i = 0; i < tids.length; i += SyobocalTitleDB.DELETE_CHUNK_SIZE) {
                const chunk = tids.slice(i, i + SyobocalTitleDB.DELETE_CHUNK_SIZE);
                const existingTitles = await manager.getRepository(SyobocalTitle).find({ where: { tid: In(chunk) } });
                for (const current of existingTitles) {
                    const next = incoming.get(current.tid)!;
                    if (
                        current.lastUpdate !== null &&
                        (next.title.lastUpdate === null || next.title.lastUpdate < current.lastUpdate)
                    ) {
                        incoming.delete(current.tid);
                    }
                }
                const eligible = chunk.filter(tid => incoming.has(tid));
                if (eligible.length === 0) continue;
                await manager.getRepository(SyobocalTitleAlias).delete({ tid: In(eligible) });
                const epRepo = manager.getRepository(SyobocalTitleEpisode);
                const old = new Map(
                    (await epRepo.find({ where: { tid: In(eligible) } })).map(row => [
                        `${row.tid}:${row.episodeNumber}`,
                        row,
                    ]),
                );
                for (const tid of eligible) {
                    const deduped = new Map(incoming.get(tid)!.episodes.map(ep => [ep.episodeNumber, ep]));
                    for (const candidate of deduped.values()) {
                        const existing = old.get(`${tid}:${candidate.episodeNumber}`);
                        if (candidate.subTitle.trim() === '') continue;
                        if (existing === undefined) newEpisodes.push(candidate);
                        else if (
                            existing.subTitle !== candidate.subTitle ||
                            existing.lookupKey !== candidate.lookupKey
                        ) {
                            await epRepo.update(
                                { id: existing.id },
                                { subTitle: candidate.subTitle, lookupKey: candidate.lookupKey },
                            );
                            if (
                                existing.subTitle.trim() !== candidate.subTitle.trim() &&
                                candidate.subTitle.trim() !== ''
                            ) {
                                await this.refreshProvenEpisodeTitles(
                                    manager,
                                    tid,
                                    candidate.episodeNumber,
                                    existing.subTitle,
                                    candidate.subTitle,
                                    incoming.get(tid)!.title.updatedAt,
                                );
                            }
                        }
                    }
                }
            }
            const accepted = [...incoming.values()];

            await this.insertChunked(
                manager,
                SyobocalTitle,
                accepted.map(x => x.title),
                true,
            );
            await this.insertChunked(
                manager,
                SyobocalTitleAlias,
                accepted.flatMap(x => x.aliases),
                false,
            );
            await this.insertChunked(manager, SyobocalTitleEpisode, newEpisodes, false);
        });
    }

    // Reconcile only changed, already-cached title rows. This adds no upstream request.
    private async refreshProvenEpisodeTitles(
        manager: EntityManager,
        tid: number,
        episodeNumber: number,
        previous: string,
        next: string,
        updatedAt: number,
    ): Promise<void> {
        const copies = await manager
            .getRepository(SeriesEpisode)
            .createQueryBuilder('ep')
            .innerJoin(Series, 's', 's.id = ep.seriesId')
            .where('s.syobocalTid = :tid', { tid })
            .andWhere('ep.episodeNumber = :episodeNumber', { episodeNumber })
            .andWhere('ep.titleSyobocalKey IS NOT NULL')
            .getMany();
        const quote = (name: string) => manager.connection.driver.escape(name);
        const column = (table: string, name: string) =>
            `${quote(table)}.${quote(databaseColumns(manager.connection, SeriesEpisode, [name])[0])}`;
        for (const current of copies) {
            if (!canRefreshSyobocalEpisodeTitle(current, tid, episodeNumber, previous, next)) continue;
            const manual = manager
                .createQueryBuilder()
                .select('1')
                .from(RecordedSeriesLink, 'l')
                .where(`l.episodeId = ${column('series_episode', 'id')}`)
                .andWhere('(l.manualLock = :locked OR l.matchMethod = :manual)');
            const boundSeries = manager
                .createQueryBuilder()
                .select('1')
                .from(Series, 's')
                .where(`s.id = ${column('series_episode', 'seriesId')}`)
                .andWhere('s.syobocalTid = :tid');
            await manager
                .createQueryBuilder()
                .update(SeriesEpisode)
                .set({ title: next.trim(), updatedAt: Math.max(Number(current.updatedAt), updatedAt) })
                .where({
                    id: current.id,
                    seriesId: current.seriesId,
                    seasonNumber: current.seasonNumber,
                    episodeNumber,
                    titleSyobocalKey: current.titleSyobocalKey!,
                    title: current.title!,
                    updatedAt: current.updatedAt,
                })
                .andWhere(`NOT EXISTS (${manual.getQuery()})`, { locked: true, manual: 'manual' })
                .andWhere(`EXISTS (${boundSeries.getQuery()})`, { tid })
                .execute();
        }
    }

    public async count(): Promise<number> {
        const connection = await this.op.getConnection();
        return await connection.getRepository(SyobocalTitle).count();
    }

    public async getLatestLastUpdate(): Promise<string | null> {
        const connection = await this.op.getConnection();
        const row = await connection
            .getRepository(SyobocalTitle)
            .createQueryBuilder('t')
            .select('MAX(t.lastUpdate)', 'max')
            .getRawOne<{ max: string | null }>();
        return row?.max ?? null;
    }

    public async listAllAliases(): Promise<SyobocalTitleAliasRecord[]> {
        const connection = await this.op.getConnection();
        const titles = await connection.getRepository(SyobocalTitle).find({ select: { tid: true, lookupKey: true } });
        const aliases = await connection.getRepository(SyobocalTitleAlias).find();
        return [
            // 正式タイトル由来のキーは常に最優先 (rank 0)
            ...titles.map(x => ({ lookupKey: x.lookupKey, tid: x.tid, rank: 0 })),
            ...aliases.map(x => ({ lookupKey: x.lookupKey, tid: x.tid, rank: x.rank })),
        ];
    }

    public async listSeasons(): Promise<SyobocalTitleSeasonRecord[]> {
        const connection = await this.op.getConnection();

        return await connection.getRepository(SyobocalTitle).find({
            select: { tid: true, lookupKey: true, firstYear: true, firstMonth: true, totalEpisodes: true },
        });
    }

    public async get(tid: number): Promise<SyobocalTitle | null> {
        const connection = await this.op.getConnection();
        return await connection.getRepository(SyobocalTitle).findOne({ where: { tid } });
    }

    public async listEpisodes(tid: number): Promise<SyobocalTitleEpisodeRecord[]> {
        const connection = await this.op.getConnection();
        return await connection
            .getRepository(SyobocalTitleEpisode)
            .find({ where: { tid }, order: { episodeNumber: 'ASC' } });
    }

    public async clear(): Promise<void> {
        const connection = await this.op.getConnection();
        // TypeORM 1.x では criteria が空の delete() が禁止されているため QueryBuilder を使う
        for (const entity of [SyobocalTitleEpisode, SyobocalTitleAlias, SyobocalTitle]) {
            await connection.createQueryBuilder().delete().from(entity).execute();
        }
    }

    /**
     * SQLite のバインド変数上限に掛からないよう分割して INSERT する
     * @param manager: トランザクション内の EntityManager
     * @param entity: 対象エンティティ
     * @param rows: 挿入する行
     * @param orUpdate: 主キー衝突時に UPDATE するか (syobocal_title のみ true)
     */
    private async insertChunked(
        manager: EntityManager,
        entity: any,
        rows: unknown[],
        orUpdate: boolean,
    ): Promise<void> {
        if (rows.length === 0) return;
        for (let i = 0; i < rows.length; i += SyobocalTitleDB.INSERT_CHUNK_SIZE) {
            const chunk = rows.slice(i, i + SyobocalTitleDB.INSERT_CHUNK_SIZE);
            const builder = manager
                .createQueryBuilder()
                .insert()
                .into(entity)
                .values(chunk as any);
            if (orUpdate === true) {
                builder.orUpdate(
                    databaseColumns(manager.connection, entity, [
                        'title',
                        'lookupKey',
                        'shortTitle',
                        'titleYomi',
                        'titleEn',
                        'cat',
                        'firstYear',
                        'firstMonth',
                        'totalEpisodes',
                        'lastUpdate',
                        'updatedAt',
                    ]),
                    databaseColumns(manager.connection, entity, ['tid']),
                );
            }
            await builder.execute();
        }
    }
}
