import type { QueryRunner } from 'typeorm';
import { withRestoreTransaction } from '../../DBRestoreUtil';
import { inject, injectable } from 'inversify';
import { EntityManager, In, IsNull, Like, Not, SelectQueryBuilder } from 'typeorm';
import ExternalSeriesLink from '../../db/entities/ExternalSeriesLink';
import Recorded from '../../db/entities/Recorded';
import RecordedSeriesLink from '../../db/entities/RecordedSeriesLink';
import Series from '../../db/entities/Series';
import SeriesAlias from '../../db/entities/SeriesAlias';
import SeriesBroadcast from '../../db/entities/SeriesBroadcast';
import SeriesChangeHistory from '../../db/entities/SeriesChangeHistory';
import SeriesEpisode from '../../db/entities/SeriesEpisode';
import SyobocalTitleEpisode from '../../db/entities/SyobocalTitleEpisode';
import { syobocalTitleProofIdentity } from '../series/SyobocalEpisodeTitleProof';
import SeriesPendingMatch from '../../db/entities/SeriesPendingMatch';
import SeriesReservationHint from '../../db/entities/SeriesReservationHint';
import Thumbnail from '../../db/entities/Thumbnail';
import VideoFile from '../../db/entities/VideoFile';
import WatchHistory from '../../db/entities/WatchHistory';
import ILogger from '../ILogger';
import ILoggerModel from '../ILoggerModel';
import { resolveBroadcastComment } from '../series/SeriesBroadcastComment';
import { resolveEpisodeDisplayTitle } from '../series/SeriesEpisodeTitle';
import IDBOperator from './IDBOperator';
import ISeriesDB, {
    CommentRepairLinkRow,
    EmptySeriesRow,
    SeriesListQuery,
    SeriesListRow,
    SeriesSummaryRow,
    FirstBroadcastRow,
    SeriesBroadcastRow,
    SeriesSeasonRow,
    NewEpisode,
    NewHistory,
    NewPendingMatch,
    NewReservationHint,
    NewSeries,
    PendingCandidate,
    RecordedSeriesInfo,
    SaveSeriesLink,
    SeriesChannelRow,
    SeriesRecordedRow,
} from './ISeriesDB';
import { databaseColumns } from './databaseColumns';
// listRecorded の生の行。放送回コメントは手動確定の判定を経て SeriesRecordedRow の broadcastComment へ畳む
type SeriesRecordedRawRow = Omit<SeriesRecordedRow, 'broadcastId' | 'broadcastComment'> & {
    broadcastId: number | string | null;
    broadcastRawComment: string | null;
    broadcastManualComment: string | null;
    broadcastManualLock: boolean | number | null;
};

@injectable()
export default class SeriesDB implements ISeriesDB {
    // IN 句のバインド変数上限 (SQLite は既定 999) を超えないように分割する単位
    private static readonly DELETE_CHUNK_SIZE = 200;

    private log: ILogger;

    constructor(
        @inject('IDBOperator') private op: IDBOperator,
        @inject('ILoggerModel') logger: ILoggerModel,
    ) {
        this.log = logger.getLogger();
    }
    async findCandidates(normalizedTitle: string): Promise<Series[]> {
        const c = await this.op.getConnection();
        const repo = c.getRepository(Series);
        const exact = await repo.find({ where: { normalizedTitle }, take: 20 });
        if (exact.length > 0) return exact;
        const key = normalizedTitle.slice(0, Math.min(4, normalizedTitle.length));
        return key ? await repo.find({ where: { normalizedTitle: Like(`%${key}%`) }, take: 100 }) : [];
    }
    public async findByNormalizedTitleExact(normalizedTitle: string, excludeSeriesId?: number): Promise<Series[]> {
        if (normalizedTitle === '') return [];
        const c = await this.op.getConnection();
        const rows = await c.getRepository(Series).find({ where: { normalizedTitle } });
        return typeof excludeSeriesId === 'number' ? rows.filter(row => row.id !== excludeSeriesId) : rows;
    }
    public async findBySyobocalTid(syobocalTid: number): Promise<Series | null> {
        const c = await this.op.getConnection();
        return await c.getRepository(Series).findOne({ where: { syobocalTid } });
    }
    public async findByAnnictId(annictId: string): Promise<Series | null> {
        const c = await this.op.getConnection();
        return await c.getRepository(Series).findOne({ where: { annictId } });
    }
    public async findByWikidataQid(wikidataQid: string): Promise<Series | null> {
        const c = await this.op.getConnection();
        return await c.getRepository(Series).findOne({ where: { wikidataQid } });
    }
    async createSeries(value: NewSeries) {
        const c = await this.op.getConnection();
        const repo = c.getRepository(Series);
        return await repo.save(repo.create(value));
    }
    async findEpisode(seriesId: number, seasonNumber: number, episodeNumber: number | null) {
        if (episodeNumber === null) return null;
        const c = await this.op.getConnection();
        return await c.getRepository(SeriesEpisode).findOne({ where: { seriesId, seasonNumber, episodeNumber } });
    }
    public async findEpisodeById(id: number): Promise<SeriesEpisode | null> {
        const c = await this.op.getConnection();
        return await c.getRepository(SeriesEpisode).findOne({ where: { id } });
    }
    async createEpisode(value: NewEpisode) {
        const c = await this.op.getConnection();
        const repo = c.getRepository(SeriesEpisode);
        return await repo.save(repo.create(value));
    }
    public async findSeriesInfoByRecordedIds(recordedIds: number[]): Promise<Map<number, RecordedSeriesInfo>> {
        const result = new Map<number, RecordedSeriesInfo>();
        if (recordedIds.length === 0) return result;
        const c = await this.op.getConnection();

        // IN 句のバインド変数上限 (SQLite は既定 999) を超えないように分割して引く
        for (let i = 0; i < recordedIds.length; i += SeriesDB.DELETE_CHUNK_SIZE) {
            const chunk = recordedIds.slice(i, i + SeriesDB.DELETE_CHUNK_SIZE);
            const rows = await c
                .getRepository(RecordedSeriesLink)
                .createQueryBuilder('l')
                .innerJoin(Series, 's', 's.id = l.seriesId')
                .leftJoin(SeriesEpisode, 'e', 'e.id = l.episodeId')
                .leftJoin(SeriesBroadcast, 'b', 'b.id = l.broadcastId')
                .where('l.recordedId IN (:...recordedIds)', { recordedIds: chunk })
                .select('l.recordedId', 'recordedId')
                .addSelect('l.seriesId', 'seriesId')
                .addSelect('s.title', 'seriesTitle')
                .addSelect('e.seasonNumber', 'seasonNumber')
                .addSelect('e.episodeNumber', 'episodeNumber')
                .addSelect('e.episodeLabel', 'episodeLabel')
                .addSelect('e.title', 'episodeTitle')
                .addSelect('b.subTitle', 'broadcastSubTitle')
                .addSelect('e.comment', 'episodeComment')
                .addSelect('e.commentSource', 'episodeCommentSource')
                .addSelect('l.airType', 'airType')
                .getRawMany<RecordedSeriesInfo & { recordedId: number; broadcastSubTitle: string | null }>();
            for (const row of rows) {
                result.set(Number(row.recordedId), {
                    seriesId: Number(row.seriesId),
                    seriesTitle: row.seriesTitle,
                    seasonNumber: row.seasonNumber === null ? null : Number(row.seasonNumber),
                    episodeNumber: row.episodeNumber === null ? null : Number(row.episodeNumber),
                    episodeLabel: row.episodeLabel ?? null,
                    // 録画詳細の表示では放送回のサブタイトルを優先する (無ければ話数共通)
                    episodeTitle: resolveEpisodeDisplayTitle(row.broadcastSubTitle, row.episodeTitle),
                    episodeComment: row.episodeComment ?? null,
                    episodeCommentSource: row.episodeCommentSource ?? null,
                    airType: row.airType,
                });
            }
        }
        return result;
    }
    public async fillEpisodeMetadata(
        episodeId: number,
        value: { title?: string | null; titleSyobocalKey?: string; comment?: string | null },
        updatedAt: number,
    ): Promise<void> {
        const c = await this.op.getConnection();
        // 手動で付け直した値を自動補完で上書きしないため、未設定の項目だけを対象にする
        if (typeof value.title === 'string') {
            const fill = c
                .createQueryBuilder()
                .update(SeriesEpisode)
                .set({ title: value.title, titleSyobocalKey: value.titleSyobocalKey ?? null, updatedAt })
                .where('id = :id', { id: episodeId })
                .andWhere('title IS NULL');
            if (value.titleSyobocalKey !== undefined) {
                const proof = syobocalTitleProofIdentity(value.titleSyobocalKey);
                if (proof === null) throw new Error('Invalid Syobocal episode title provenance');
                const quote = (name: string) => c.driver.escape(name);
                const episodeSeries = `${quote('series_episode')}.${quote(databaseColumns(c, SeriesEpisode, ['seriesId'])[0])}`;
                const current = c
                    .createQueryBuilder()
                    .select('1')
                    .from(SyobocalTitleEpisode, 'source')
                    .innerJoin(Series, 's', 's.syobocalTid = source.tid')
                    .where(`s.id = ${episodeSeries}`)
                    .andWhere('source.tid = :tid')
                    .andWhere('source.episodeNumber = :episode')
                    .andWhere('source.subTitle = :expected');
                const manual = c
                    .createQueryBuilder()
                    .select('1')
                    .from(RecordedSeriesLink, 'l')
                    .where('l.episodeId = :id')
                    .andWhere('(l.manualLock = :locked OR l.matchMethod = :manual)');
                // Do not claim a stale dictionary value or a manual link.
                fill.andWhere('seasonNumber = :season AND episodeNumber = :episode', proof)
                    .andWhere(`EXISTS (${current.getQuery()})`, { ...proof, expected: value.title })
                    .andWhere(`NOT EXISTS (${manual.getQuery()})`, { locked: true, manual: 'manual' });
            }
            await fill.execute();
        }
        if (typeof value.comment === 'string') {
            await c
                .createQueryBuilder()
                .update(SeriesEpisode)
                .set({ comment: value.comment, commentSource: 'dictionary', updatedAt })
                .where('id = :id', { id: episodeId })
                .andWhere('comment IS NULL')
                .execute();
        }
    }
    public async updateEpisodeComment(episodeId: number, comment: string | null, updatedAt: number): Promise<boolean> {
        const c = await this.op.getConnection();
        const result = await c
            .createQueryBuilder()
            .update(SeriesEpisode)
            // 手動設定は出所を manual にして以後の自動補完から守る。削除 (null) の場合も同様に
            // manual を残し、次の同期で辞書の値が戻ってこないようにする
            .set({ comment, commentSource: 'manual', updatedAt })
            .where('id = :id', { id: episodeId })
            .execute();

        return (result.affected ?? 0) > 0;
    }
    public async updateSeriesComment(
        seriesId: number,
        comment: string | null,
        source: 'dictionary' | 'manual',
        updatedAt: number,
    ): Promise<boolean> {
        const c = await this.op.getConnection();
        const result = await c
            .createQueryBuilder()
            .update(Series)
            .set({ comment, commentSource: source, updatedAt })
            .where('id = :id', { id: seriesId })
            .execute();

        return (result.affected ?? 0) > 0;
    }
    async findLink(recordedId: number) {
        const c = await this.op.getConnection();
        return await c.getRepository(RecordedSeriesLink).findOne({ where: { recordedId } });
    }
    async saveLink(value: SaveSeriesLink) {
        const c = await this.op.getConnection();
        const repo = c.getRepository(RecordedSeriesLink);
        const current = await repo.findOne({ where: { recordedId: value.recordedId } });
        return await repo.save(repo.create({ ...current, ...value, createdAt: current?.createdAt ?? value.createdAt }));
    }
    public async list(keyword: string | undefined, offset: number, limit: number): Promise<[Series[], number]> {
        const c = await this.op.getConnection();
        const where = keyword
            ? [{ title: Like(`%${keyword}%`) }, { normalizedTitle: Like(`%${keyword}%`) }]
            : undefined;
        return await c
            .getRepository(Series)
            .findAndCount({ where, order: { updatedAt: 'DESC' }, skip: offset, take: limit });
    }
    public async findByNormalizedTitlePrefix(
        prefix: string,
        limit: number,
        excludeSeriesId?: number,
    ): Promise<Series[]> {
        if (prefix === '') return [];
        const c = await this.op.getConnection();
        const qb = c
            .getRepository(Series)
            .createQueryBuilder('s')
            // LIKE のワイルドカードはタイトルに含まれうるためエスケープする
            .where("s.normalizedTitle LIKE :prefix ESCAPE '\\\\'", { prefix: `${SeriesDB.escapeLike(prefix)}%` });
        if (typeof excludeSeriesId === 'number') qb.andWhere('s.id <> :excludeSeriesId', { excludeSeriesId });
        return await qb.orderBy('s.normalizedTitle', 'ASC').limit(limit).getMany();
    }

    /**
     * LIKE のパターン文字 (% _ \) をエスケープする
     */
    private static escapeLike(value: string): string {
        return value.replace(/[\\%_]/g, x => `\\${x}`);
    }

    /**
     * 一覧と総件数で共通の絞り込み条件 (集計を伴わないもの) を適用する。
     * 一覧側と件数側で条件がずれると total が合わなくなるため 1 箇所にまとめている
     */
    private static applyListWhere(qb: SelectQueryBuilder<Series>, option: SeriesListQuery): void {
        if (option.keyword) {
            qb.andWhere('(s.title LIKE :kw OR s.normalizedTitle LIKE :kw OR s.titleKana LIKE :kw)', {
                kw: `%${option.keyword}%`,
            });
        }
        if (typeof option.seasonYear === 'number') {
            qb.andWhere('s.seasonYear = :seasonYear', { seasonYear: option.seasonYear });
        }
        if (typeof option.seasonName === 'string' && option.seasonName !== '') {
            qb.andWhere('s.seasonName = :seasonName', { seasonName: option.seasonName });
        }
        // 外部の作品辞書 (しょぼいカレンダー / Annict / Wikidata) の ID を 1 つでも持つものを「辞書起点」とみなす
        const externalIds = '(s.syobocalTid IS NOT NULL OR s.annictId IS NOT NULL OR s.wikidataQid IS NOT NULL)';
        if (option.origin === 'dictionary') {
            qb.andWhere(externalIds);
        } else if (option.origin === 'local') {
            qb.andWhere(`NOT ${externalIds}`);
        }
    }

    public async query(option: SeriesListQuery): Promise<[SeriesListRow[], number]> {
        const c = await this.op.getConnection();
        // 録画件数・容量・初回/最終放送日時・未視聴数を 1 クエリで集計する。
        // watch_history は録画に対して複数行 (動画ファイル単位) 付きうるため、
        // 「視聴済みの録画 ID」を DISTINCT で数えてから引き算する
        const base = c
            .getRepository(Series)
            .createQueryBuilder('s')
            .leftJoin(RecordedSeriesLink, 'l', 'l.seriesId = s.id')
            .leftJoin(Recorded, 'r', 'r.id = l.recordedId')
            .leftJoin(VideoFile, 'v', 'v.recordedId = l.recordedId')
            .leftJoin(WatchHistory, 'w', "w.recordedId = l.recordedId AND w.status = 'watched'")
            .select('s.id', 'seriesId')
            .addSelect('COUNT(DISTINCT l.recordedId)', 'recordedCount')
            .addSelect('COALESCE(SUM(v.size), 0)', 'totalFileSize')
            .addSelect('MIN(r.startAt)', 'firstAiredAt')
            .addSelect('MAX(r.startAt)', 'lastAiredAt')
            .addSelect('COUNT(DISTINCT w.recordedId)', 'watchedCount')
            .groupBy('s.id');

        SeriesDB.applyListWhere(base, option);
        // 放送中/完結は「最終録画からの経過時間」と「総話数への到達」で判定する。
        // 総話数が不明な作品は経過時間だけで判断する
        if (option.status === 'onair') {
            base.having('MAX(r.startAt) >= :threshold', { threshold: Date.now() - option.onairWithinMs });
        } else if (option.status === 'finished') {
            base.having('MAX(r.startAt) < :threshold OR MAX(r.startAt) IS NULL', {
                threshold: Date.now() - option.onairWithinMs,
            });
        }

        const sortColumn: Record<SeriesListQuery['sort'], string> = {
            updatedAt: 's.updatedAt',
            // 読み仮名があればそれを、無ければ正規化タイトルを使う (あいうえお順)
            title: 'COALESCE(s.titleKana, s.normalizedTitle)',
            firstAiredAt: 'MIN(r.startAt)',
            lastAiredAt: 'MAX(r.startAt)',
            recordedCount: 'COUNT(DISTINCT l.recordedId)',
            totalFileSize: 'COALESCE(SUM(v.size), 0)',
        };
        const direction = option.order === 'asc' ? 'ASC' : 'DESC';
        const rows = await base
            .clone()
            .orderBy(sortColumn[option.sort], direction)
            // 同値のときの並びを安定させる
            .addOrderBy('s.id', 'ASC')
            .offset(option.offset)
            .limit(option.limit)
            .getRawMany<{
                seriesId: number;
                recordedCount: string;
                totalFileSize: string;
                firstAiredAt: string | null;
                lastAiredAt: string | null;
                watchedCount: string;
            }>();

        // 総件数。放送状態の絞り込み (HAVING) が無い場合は集計を伴わない COUNT で済むため、
        // 重い GROUP BY を 2 回走らせない (実データ 983 シリーズで約 620ms → 数 ms)
        let total: number;
        if (typeof option.status === 'undefined') {
            const counter = c.getRepository(Series).createQueryBuilder('s');
            SeriesDB.applyListWhere(counter, option);
            total = await counter.getCount();
        } else {
            total = (await base.clone().getRawMany()).length;
        }
        if (rows.length === 0) return [[], total];

        const series = await c.getRepository(Series).find({ where: { id: In(rows.map(x => Number(x.seriesId))) } });
        const byId = new Map(series.map(x => [x.id, x]));
        const result: SeriesListRow[] = [];
        for (const row of rows) {
            const item = byId.get(Number(row.seriesId));
            if (typeof item === 'undefined') continue;
            const recordedCount = Number(row.recordedCount);
            result.push({
                series: item,
                recordedCount,
                totalFileSize: Number(row.totalFileSize),
                firstAiredAt: row.firstAiredAt === null ? null : Number(row.firstAiredAt),
                lastAiredAt: row.lastAiredAt === null ? null : Number(row.lastAiredAt),
                unwatchedCount: Math.max(0, recordedCount - Number(row.watchedCount)),
            });
        }
        return [result, total];
    }

    /**
     * シリーズ 1 件分の集計値を返す (一覧の query() と同じ集計をシリーズ詳細でも使う)
     * @param seriesId: number
     * @return Promise<SeriesSummaryRow | null> シリーズが無い (録画も無い) 場合は null
     */
    public async querySummary(seriesId: number): Promise<SeriesSummaryRow | null> {
        const c = await this.op.getConnection();
        const row = await c
            .getRepository(Series)
            .createQueryBuilder('s')
            .leftJoin(RecordedSeriesLink, 'l', 'l.seriesId = s.id')
            .leftJoin(Recorded, 'r', 'r.id = l.recordedId')
            .leftJoin(VideoFile, 'v', 'v.recordedId = l.recordedId')
            .leftJoin(WatchHistory, 'w', "w.recordedId = l.recordedId AND w.status = 'watched'")
            .select('COUNT(DISTINCT l.recordedId)', 'recordedCount')
            .addSelect('COALESCE(SUM(v.size), 0)', 'totalFileSize')
            .addSelect('MIN(r.startAt)', 'firstAiredAt')
            .addSelect('MAX(r.startAt)', 'lastAiredAt')
            .addSelect('COUNT(DISTINCT w.recordedId)', 'watchedCount')
            .where('s.id = :seriesId', { seriesId: seriesId })
            .groupBy('s.id')
            .getRawOne<{
                recordedCount: string;
                totalFileSize: string;
                firstAiredAt: string | null;
                lastAiredAt: string | null;
                watchedCount: string;
            }>();
        if (typeof row === 'undefined') {
            return null;
        }

        const recordedCount = Number(row.recordedCount);

        return {
            recordedCount: recordedCount,
            totalFileSize: Number(row.totalFileSize),
            firstAiredAt: row.firstAiredAt === null ? null : Number(row.firstAiredAt),
            lastAiredAt: row.lastAiredAt === null ? null : Number(row.lastAiredAt),
            unwatchedCount: Math.max(0, recordedCount - Number(row.watchedCount)),
        };
    }

    public async listRecordedForSeriesIds(seriesIds: number[]): Promise<Map<number, SeriesRecordedRow[]>> {
        const result = new Map<number, SeriesRecordedRow[]>();
        if (seriesIds.length === 0) return result;
        const c = await this.op.getConnection();
        const rows = await c
            .getRepository(RecordedSeriesLink)
            .createQueryBuilder('l')
            .innerJoin(Recorded, 'r', 'r.id = l.recordedId')
            .leftJoin(SeriesEpisode, 'e', 'e.id = l.episodeId')
            .where('l.seriesId IN (:...seriesIds)', { seriesIds })
            .select('l.seriesId', 'seriesId')
            .addSelect('l.recordedId', 'recordedId')
            .addSelect('l.channelId', 'channelId')
            .addSelect('r.startAt', 'startAt')
            .addSelect('e.seasonNumber', 'seasonNumber')
            .addSelect('e.episodeNumber', 'episodeNumber')
            .getRawMany<SeriesRecordedRow & { seriesId: number }>();
        for (const row of rows) {
            const list = result.get(Number(row.seriesId)) ?? [];
            list.push(row);
            result.set(Number(row.seriesId), list);
        }
        return result;
    }

    public async listSeasons(): Promise<SeriesSeasonRow[]> {
        const c = await this.op.getConnection();
        return await c
            .getRepository(Series)
            .createQueryBuilder('s')
            .where('s.seasonYear IS NOT NULL')
            .select('s.seasonYear', 'seasonYear')
            .addSelect('s.seasonName', 'seasonName')
            .addSelect('COUNT(*)', 'count')
            .groupBy('s.seasonYear')
            .addGroupBy('s.seasonName')
            .orderBy('s.seasonYear', 'DESC')
            .addOrderBy('s.seasonName', 'ASC')
            .getRawMany<SeriesSeasonRow>();
    }

    public async listSeriesInSeason(seasonYear: number, seasonName: string): Promise<Series[]> {
        const c = await this.op.getConnection();
        return await c
            .getRepository(Series)
            .createQueryBuilder('s')
            .where('s.seasonYear = :seasonYear', { seasonYear })
            .andWhere('s.seasonName = :seasonName', { seasonName })
            .orderBy('s.id', 'ASC')
            .getMany();
    }

    /**
     * 放送開始が [from, to) の初回放送 (airType = 'first') を、シリーズの表示名つきで返す (C5 の新番組検出)
     * @param from: number 範囲の開始 (ms, 含む)
     * @param to: number 範囲の終了 (ms, 含まない)
     * @return Promise<FirstBroadcastRow[]>
     */
    public async listFirstBroadcastsInRange(from: number, to: number): Promise<FirstBroadcastRow[]> {
        const c = await this.op.getConnection();
        const rows = await c
            .getRepository(SeriesBroadcast)
            .createQueryBuilder('b')
            .innerJoin(Series, 's', 's.id = b.seriesId')
            .where('b.airType = :airType', { airType: 'first' })
            .andWhere('b.startAt >= :from', { from })
            .andWhere('b.startAt < :to', { to })
            .select('b.seriesId', 'seriesId')
            .addSelect('s.title', 'seriesTitle')
            .addSelect('b.channelId', 'channelId')
            .addSelect('b.startAt', 'startAt')
            .getRawMany<{
                seriesId: number | string;
                seriesTitle: string;
                channelId: number | string;
                startAt: number | string;
            }>();
        return rows.map(x => ({
            seriesId: Number(x.seriesId),
            seriesTitle: x.seriesTitle,
            channelId: Number(x.channelId),
            startAt: Number(x.startAt),
            airType: 'first',
        }));
    }

    public async listBroadcastsForSeriesIds(seriesIds: number[]): Promise<SeriesBroadcastRow[]> {
        if (seriesIds.length === 0) return [];
        const c = await this.op.getConnection();
        const rows = await c
            .getRepository(SeriesBroadcast)
            .createQueryBuilder('b')
            .where('b.seriesId IN (:...seriesIds)', { seriesIds })
            .select('b.seriesId', 'seriesId')
            .addSelect('b.channelId', 'channelId')
            .addSelect('b.startAt', 'startAt')
            .addSelect('b.airType', 'airType')
            .getRawMany<{
                seriesId: number | string;
                channelId: number | string;
                startAt: number | string;
                airType: string;
            }>();
        return rows.map(x => ({
            seriesId: Number(x.seriesId),
            channelId: Number(x.channelId),
            startAt: Number(x.startAt),
            airType: x.airType,
        }));
    }

    public async findFirstAiredAtMap(): Promise<Map<number, number>> {
        const c = await this.op.getConnection();
        const rows = await c
            .getRepository(RecordedSeriesLink)
            .createQueryBuilder('l')
            .innerJoin(Recorded, 'r', 'r.id = l.recordedId')
            .select('l.seriesId', 'seriesId')
            .addSelect('MIN(r.startAt)', 'firstAiredAt')
            .groupBy('l.seriesId')
            .getRawMany<{ seriesId: number; firstAiredAt: string }>();
        return new Map(rows.map(x => [Number(x.seriesId), Number(x.firstAiredAt)]));
    }

    public async getSeries(id: number): Promise<Series | null> {
        const c = await this.op.getConnection();
        return await c.getRepository(Series).findOne({ where: { id } });
    }
    public async listRecorded(seriesId: number, channelId?: number): Promise<SeriesRecordedRow[]> {
        const c = await this.op.getConnection();
        let qb = c
            .getRepository(RecordedSeriesLink)
            .createQueryBuilder('l')
            .innerJoin(Recorded, 'r', 'r.id = l.recordedId')
            .leftJoin(SeriesEpisode, 'e', 'e.id = l.episodeId')
            .where('l.seriesId = :seriesId', { seriesId })
            .select('l.recordedId', 'recordedId')
            .addSelect('l.channelId', 'channelId')
            .addSelect('r.channelName', 'channelName')
            .addSelect('r.name', 'recordedTitle')
            .addSelect('r.startAt', 'startAt')
            .addSelect('r.endAt', 'endAt')
            .addSelect('l.episodeId', 'episodeId')
            .addSelect('e.seasonNumber', 'seasonNumber')
            .addSelect('e.episodeNumber', 'episodeNumber')
            .addSelect('e.episodeLabel', 'episodeLabel')
            .addSelect('e.title', 'episodeTitle')
            .addSelect('e.comment', 'episodeComment')
            .addSelect('e.commentSource', 'episodeCommentSource')
            .leftJoin(SeriesBroadcast, 'b', 'b.id = l.broadcastId')
            .addSelect('l.broadcastId', 'broadcastId')
            .addSelect('b.subTitle', 'broadcastSubTitle')
            .addSelect('b.comment', 'broadcastRawComment')
            .addSelect('b.manualComment', 'broadcastManualComment')
            .addSelect('b.manualLock', 'broadcastManualLock')
            .addSelect('l.airType', 'airType')
            .addSelect('l.confidence', 'confidence')
            .orderBy('COALESCE(e.seasonNumber, 1)', 'ASC')
            .addOrderBy('COALESCE(e.episodeNumber, 999999)', 'ASC')
            .addOrderBy('r.startAt', 'ASC');
        if (typeof channelId === 'number') qb = qb.andWhere('l.channelId = :channelId', { channelId });
        const rows = await qb.getRawMany<SeriesRecordedRawRow>();
        return rows.map(row => {
            const { broadcastRawComment, broadcastManualComment, broadcastManualLock, ...result } = row;
            return {
                ...result,
                broadcastId: row.broadcastId === null || row.broadcastId === undefined ? null : Number(row.broadcastId),
                broadcastComment: resolveBroadcastComment({
                    comment: broadcastRawComment ?? null,
                    manualComment: broadcastManualComment ?? null,
                    manualLock: broadcastManualLock ?? null,
                }),
            };
        });
    }
    public async findEpisodeRecordingDetails(
        ids: number[],
    ): Promise<{ recorded: Recorded[]; histories: WatchHistory[] }> {
        if (ids.length === 0) return { recorded: [], histories: [] };
        const c = await this.op.getConnection();
        const [recorded, histories] = await Promise.all([
            c
                .getRepository(Recorded)
                .find({ where: { id: In(ids) }, relations: { videoFiles: true, thumbnails: true, dropLogFile: true } }),
            c.getRepository(WatchHistory).find({ where: { recordedId: In(ids) } }),
        ]);
        return { recorded, histories };
    }
    public async listChannels(seriesId: number): Promise<SeriesChannelRow[]> {
        const c = await this.op.getConnection();
        // channelId は recorded_series_link に非正規化済みのため recorded への JOIN 無しで集計できる (§4.2)
        return await c
            .getRepository(RecordedSeriesLink)
            .createQueryBuilder('l')
            .innerJoin(Recorded, 'r', 'r.id = l.recordedId')
            .where('l.seriesId = :seriesId', { seriesId })
            .select('l.channelId', 'channelId')
            .addSelect('r.channelName', 'channelName')
            .addSelect('COUNT(*)', 'count')
            .groupBy('l.channelId')
            .addGroupBy('r.channelName')
            .orderBy('r.channelName', 'ASC')
            .getRawMany<SeriesChannelRow>();
    }
    public async findThumbnailPaths(seriesIds: number[]): Promise<Map<number, string>> {
        const result = new Map<number, string>();
        if (seriesIds.length === 0) return result;
        const c = await this.op.getConnection();
        // シリーズごとに「最も小さい thumbnail.id」を代表として取る
        const rows = await c
            .getRepository(RecordedSeriesLink)
            .createQueryBuilder('l')
            .innerJoin(Thumbnail, 't', 't.recordedId = l.recordedId')
            .where('l.seriesId IN (:...seriesIds)', { seriesIds })
            .select('l.seriesId', 'seriesId')
            .addSelect('MIN(t.id)', 'thumbnailId')
            .groupBy('l.seriesId')
            .getRawMany<{ seriesId: number; thumbnailId: number }>();
        if (rows.length === 0) return result;

        const thumbnails = await c
            .getRepository(Thumbnail)
            .find({ where: { id: In(rows.map(x => Number(x.thumbnailId))) } });
        const byId = new Map(thumbnails.map(x => [x.id, x.filePath]));
        for (const row of rows) {
            const filePath = byId.get(Number(row.thumbnailId));
            if (typeof filePath === 'string') result.set(Number(row.seriesId), filePath);
        }
        return result;
    }
    public async deleteLink(recordedId: number): Promise<void> {
        const c = await this.op.getConnection();
        await c.getRepository(RecordedSeriesLink).delete({ recordedId });
    }
    public async countOtherLinksByEpisode(episodeId: number, recordedId: number): Promise<number> {
        const c = await this.op.getConnection();
        return await c.getRepository(RecordedSeriesLink).count({ where: { episodeId, recordedId: Not(recordedId) } });
    }
    public async updateExternalMetadata(
        id: number,
        value: {
            title?: string;
            titleSource?: string | null;
            // 自動判定の引き当てキー。作品辞書で作品が確定しているシリーズだけ、辞書の正式タイトル由来のキーへ寄せる
            normalizedTitle?: string;
            annictId?: string | null;
            syobocalTid?: number | null;
            wikidataQid?: string | null;
            tmdbId?: number | null;
            titleKana?: string | null;
            seasonYear?: number | null;
            seasonName?: string | null;
            seasonSource?: string | null;
            totalEpisodes?: number | null;
        },
    ): Promise<void> {
        const c = await this.op.getConnection();
        await c.getRepository(Series).update({ id }, { ...value, updatedAt: Date.now() });
    }

    // --- 未確定キュー ---
    public async upsertPendingMatch(value: NewPendingMatch): Promise<SeriesPendingMatch> {
        const c = await this.op.getConnection();
        const repo = c.getRepository(SeriesPendingMatch);
        const current = await repo.findOne({ where: { recordedId: value.recordedId } });
        return await repo.save(
            repo.create({
                id: current?.id,
                recordedId: value.recordedId,
                normalizedTitle: value.normalizedTitle,
                channelId: value.channelId,
                candidatesJson: JSON.stringify(value.candidates),
                reason: value.reason ?? current?.reason ?? 'ambiguous',
                createdAt: current?.createdAt ?? value.createdAt,
            }),
        );
    }
    public async listPendingMatches(offset: number, limit: number): Promise<[SeriesPendingMatch[], number]> {
        const c = await this.op.getConnection();
        return await c
            .getRepository(SeriesPendingMatch)
            .findAndCount({ order: { createdAt: 'DESC' }, skip: offset, take: limit });
    }
    public async getPendingMatch(id: number): Promise<SeriesPendingMatch | null> {
        const c = await this.op.getConnection();
        return await c.getRepository(SeriesPendingMatch).findOne({ where: { id } });
    }
    public async findPendingMatchByRecordedId(recordedId: number): Promise<SeriesPendingMatch | null> {
        const c = await this.op.getConnection();
        return await c.getRepository(SeriesPendingMatch).findOne({ where: { recordedId } });
    }
    public async deletePendingMatchByRecordedId(recordedId: number): Promise<void> {
        const c = await this.op.getConnection();
        await c.getRepository(SeriesPendingMatch).delete({ recordedId });
    }
    public async deletePendingMatch(id: number): Promise<void> {
        const c = await this.op.getConnection();
        await c.getRepository(SeriesPendingMatch).delete({ id });
    }
    /**
     * candidatesJson (SeriesPendingMatch のカラム) をパースする
     * 壊れた JSON が入っていても呼び出し元の一覧表示全体を落とさないよう空配列を返す。
     * インスタンスのロガーを使うため static ではなくインスタンスメソッドにしている
     * @param json: string
     * @param context: string | undefined ログに出す識別情報 (呼び出し元で分かる場合のみ)
     * @return PendingCandidate[]
     */
    public parsePendingCandidates(json: string, context?: string): PendingCandidate[] {
        try {
            const value = JSON.parse(json);
            return Array.isArray(value) ? value : [];
        } catch (err) {
            this.log.system.error(
                `SeriesDB.parsePendingCandidates: failed to parse candidatesJson${
                    typeof context === 'undefined' ? '' : ` (${context})`
                }`,
            );
            this.log.system.error(err);
            return [];
        }
    }

    // --- エイリアス辞書 ---
    public async findAlias(normalizedTitle: string): Promise<SeriesAlias | null> {
        const c = await this.op.getConnection();
        return await c.getRepository(SeriesAlias).findOne({ where: { normalizedTitle } });
    }
    public async upsertAlias(
        normalizedTitle: string,
        seriesId: number,
        createdAt: number,
        source: string = 'manual',
    ): Promise<SeriesAlias> {
        const c = await this.op.getConnection();
        const repo = c.getRepository(SeriesAlias);
        const current = await repo.findOne({ where: { normalizedTitle } });
        return await repo.save(
            repo.create({
                id: current?.id,
                normalizedTitle,
                seriesId,
                source,
                createdAt: current?.createdAt ?? createdAt,
            }),
        );
    }
    public async listAlias(seriesId?: number): Promise<SeriesAlias[]> {
        const c = await this.op.getConnection();
        return await c
            .getRepository(SeriesAlias)
            .find({ where: typeof seriesId === 'number' ? { seriesId } : undefined, order: { createdAt: 'DESC' } });
    }
    public async getAlias(id: number): Promise<SeriesAlias | null> {
        const c = await this.op.getConnection();
        return await c.getRepository(SeriesAlias).findOne({ where: { id } });
    }
    public async updateAlias(id: number, seriesId: number, source: string): Promise<SeriesAlias> {
        const c = await this.op.getConnection();
        const repo = c.getRepository(SeriesAlias);
        const current = await repo.findOne({ where: { id } });
        if (current === null) throw new Error('SeriesAliasIsNotFound');
        // 正規化タイトルは辞書の引き当てキーなので変更しない (別の表記を足したい場合は新規登録する)
        return await repo.save(repo.create({ ...current, seriesId, source }));
    }
    public async deleteAlias(id: number): Promise<void> {
        const c = await this.op.getConnection();
        await c.getRepository(SeriesAlias).delete({ id });
    }

    // --- 変更履歴 / Undo ---
    public async addHistory(value: NewHistory): Promise<SeriesChangeHistory> {
        const c = await this.op.getConnection();
        const repo = c.getRepository(SeriesChangeHistory);
        return await repo.save(
            repo.create({
                recordedId: value.recordedId,
                action: value.action,
                previousSeriesId: value.previous?.seriesId ?? null,
                previousEpisodeId: value.previous?.episodeId ?? null,
                previousAirType: value.previous?.airType ?? null,
                // 既存 MySQL の varchar(32) に収まる形式。旧履歴の値は従来どおり読める。
                previousMatchMethod:
                    value.previous == null ? null : `${value.previous.matchMethod}:${value.previous.broadcastId ?? ''}`,
                previousConfidence: value.previous?.confidence ?? null,
                previousManualLock: value.previous?.manualLock ?? null,
                undone: false,
                createdAt: value.createdAt,
            }),
        );
    }
    public async getHistory(id: number): Promise<SeriesChangeHistory | null> {
        const c = await this.op.getConnection();
        return await c.getRepository(SeriesChangeHistory).findOne({ where: { id } });
    }
    public async getLatestHistoryForRecorded(recordedId: number): Promise<SeriesChangeHistory | null> {
        const c = await this.op.getConnection();
        return await c
            .getRepository(SeriesChangeHistory)
            .findOne({ where: { recordedId, undone: false }, order: { createdAt: 'DESC' } });
    }
    public async markHistoryUndone(id: number): Promise<void> {
        const c = await this.op.getConnection();
        await c.getRepository(SeriesChangeHistory).update({ id }, { undone: true });
    }

    // --- マージ / 分割 ---
    public async mergeSeries(fromSeriesId: number, toSeriesId: number): Promise<number> {
        if (fromSeriesId === toSeriesId) return 0;
        const c = await this.op.getConnection();
        return await c.transaction(async manager => {
            const linkRepo = manager.getRepository(RecordedSeriesLink);
            const episodeRepo = manager.getRepository(SeriesEpisode);
            const aliasRepo = manager.getRepository(SeriesAlias);
            const seriesRepo = manager.getRepository(Series);

            const broadcastRepo = manager.getRepository(SeriesBroadcast);
            // 移行元の話数 ID → 移行先の話数 ID (同じ話数を複数の録画・放送回が指していても 1 件だけ作る)
            const episodeMap = new Map<number, number>();
            // 同一エピソード識別 (season, episodeNumber) が移行先に既にあれば張り替え、無ければ新規作成する
            const toEpisodeId = async (srcEpisodeId: number | null): Promise<number | null> => {
                if (srcEpisodeId === null) return null;
                const cached = episodeMap.get(srcEpisodeId);
                if (cached !== undefined) return cached;
                const src = await episodeRepo.findOne({ where: { id: srcEpisodeId } });
                if (!src) return null;
                const existing = await episodeRepo.findOne({
                    where: {
                        seriesId: toSeriesId,
                        seasonNumber: src.seasonNumber,
                        episodeNumber: src.episodeNumber === null ? IsNull() : src.episodeNumber,
                    },
                });
                const id = existing
                    ? existing.id
                    : (
                          await episodeRepo.save(
                              episodeRepo.create({
                                  seriesId: toSeriesId,
                                  seasonNumber: src.seasonNumber,
                                  episodeNumber: src.episodeNumber,
                                  episodeLabel: src.episodeLabel,
                                  title: src.title,
                                  airedAt: src.airedAt,
                                  createdAt: src.createdAt,
                                  updatedAt: Date.now(),
                              }),
                          )
                      ).id;
                episodeMap.set(srcEpisodeId, id);
                return id;
            };

            const links = await linkRepo.find({ where: { seriesId: fromSeriesId } });
            for (const link of links) {
                const newEpisodeId = await toEpisodeId(link.episodeId);
                await linkRepo.update(
                    { id: link.id },
                    { seriesId: toSeriesId, episodeId: newEpisodeId, updatedAt: Date.now() },
                );
            }
            const externalRepo = manager.getRepository(ExternalSeriesLink);
            const externalLinks = await externalRepo.find({ where: { seriesId: fromSeriesId } });
            for (const link of externalLinks) {
                await externalRepo.update(
                    { id: link.id },
                    { seriesId: toSeriesId, episodeId: await toEpisodeId(link.episodeId), updatedAt: Date.now() },
                );
            }
            // 放送回は移行先のシリーズへ付け替える (話数の参照も移行先の話数へ張り替える)
            const broadcasts = await broadcastRepo.find({ where: { seriesId: fromSeriesId } });
            for (const broadcast of broadcasts) {
                await broadcastRepo.update(
                    { id: broadcast.id },
                    {
                        seriesId: toSeriesId,
                        episodeId: await toEpisodeId(broadcast.episodeId),
                        updatedAt: Date.now(),
                    },
                );
            }
            await aliasRepo.update({ seriesId: fromSeriesId }, { seriesId: toSeriesId });
            await episodeRepo.delete({ seriesId: fromSeriesId });
            await seriesRepo.delete({ id: fromSeriesId });
            await seriesRepo.update({ id: toSeriesId }, { updatedAt: Date.now() });
            return links.length;
        });
    }
    public async splitSeries(sourceSeriesId: number, recordedIds: number[], newTitle: string): Promise<Series> {
        if (recordedIds.length === 0) throw new Error('SplitTargetIsEmpty');
        const c = await this.op.getConnection();
        return await c.transaction(async manager => {
            const linkRepo = manager.getRepository(RecordedSeriesLink);
            const seriesRepo = manager.getRepository(Series);
            const now = Date.now();
            const source = await seriesRepo.findOne({ where: { id: sourceSeriesId } });
            if (!source) throw new Error('SeriesIsNotFound');
            const newSeries = await seriesRepo.save(
                seriesRepo.create({
                    title: newTitle,
                    normalizedTitle: source.normalizedTitle,
                    mediaType: source.mediaType,
                    preferredChannelId: null,
                    syobocalTid: null,
                    annictId: null,
                    tmdbId: null,
                    createdAt: now,
                    updatedAt: now,
                }),
            );
            // 分割後は話数の対応関係が崩れるため episodeId / broadcastId はクリアし、再解決 (再割当) に委ねる
            // (放送回は他の録画と共有しうるため、放送回の行そのものは移さない)
            for (const recordedId of recordedIds) {
                await linkRepo.update(
                    { recordedId, seriesId: sourceSeriesId },
                    {
                        seriesId: newSeries.id,
                        episodeId: null,
                        broadcastId: null,
                        matchMethod: 'manual',
                        manualLock: true,
                        updatedAt: now,
                    },
                );
            }
            return newSeries;
        });
    }

    /**
     * 録画が 1 件も紐づいていないシリーズを列挙する
     * @return Promise<EmptySeriesRow[]> 更新日時の新しい順
     */
    public async listEmptySeries(): Promise<EmptySeriesRow[]> {
        const c = await this.op.getConnection();
        const series = await c
            .getRepository(Series)
            .createQueryBuilder('s')
            .leftJoin(RecordedSeriesLink, 'l', 'l.seriesId = s.id')
            .where('l.id IS NULL')
            .orderBy('s.updatedAt', 'DESC')
            .getMany();
        if (series.length === 0) return [];

        const ids = series.map(s => s.id);
        const aliasCounts = await this.countBySeriesId(SeriesAlias, ids);
        const episodeCounts = await this.countBySeriesId(SeriesEpisode, ids);

        return series.map(s => {
            return {
                series: s,
                aliasCount: aliasCounts.get(s.id) ?? 0,
                episodeCount: episodeCounts.get(s.id) ?? 0,
            };
        });
    }

    /**
     * seriesId ごとの行数を数える (SQLite のバインド変数上限を避けるため分割して問い合わせる)
     * @param entity: 対象エンティティ (seriesId 列を持つこと)
     * @param ids: number[] シリーズ ID
     * @return Promise<Map<number, number>> seriesId -> 件数
     */
    private async countBySeriesId(entity: any, ids: number[]): Promise<Map<number, number>> {
        const c = await this.op.getConnection();
        const result = new Map<number, number>();
        for (let i = 0; i < ids.length; i += SeriesDB.DELETE_CHUNK_SIZE) {
            const chunk = ids.slice(i, i + SeriesDB.DELETE_CHUNK_SIZE);
            const rows = await c
                .getRepository(entity)
                .createQueryBuilder('t')
                .select('t.seriesId', 'seriesId')
                .addSelect('COUNT(*)', 'cnt')
                .where('t.seriesId IN (:...ids)', { ids: chunk })
                .groupBy('t.seriesId')
                .getRawMany();
            for (const row of rows) {
                result.set(Number(row.seriesId), Number(row.cnt));
            }
        }
        return result;
    }

    /**
     * シリーズを関連レコードごと削除する。録画が紐づいているシリーズは削除しない
     * @param ids: number[] 削除対象のシリーズ ID
     * @return Promise<number> 実際に削除したシリーズ数
     */
    public async deleteSeriesByIds(ids: number[]): Promise<number> {
        if (ids.length === 0) return 0;
        const c = await this.op.getConnection();
        return await c.transaction(async manager => {
            const linkRepo = manager.getRepository(RecordedSeriesLink);
            const seriesRepo = manager.getRepository(Series);
            let deleted = 0;
            for (let i = 0; i < ids.length; i += SeriesDB.DELETE_CHUNK_SIZE) {
                const chunk = ids.slice(i, i + SeriesDB.DELETE_CHUNK_SIZE);
                // 並行して録画が紐づいたシリーズは対象外にする
                const links = await linkRepo.find({ where: { seriesId: In(chunk) } });
                const used = new Set(links.map(l => l.seriesId));
                const externalRepo = manager.getRepository(ExternalSeriesLink);
                const locked = await externalRepo.find({ where: { seriesId: In(chunk), manualLock: true } });
                for (const link of locked) used.add(link.seriesId);
                const targets = chunk.filter(id => used.has(id) === false);
                if (targets.length === 0) continue;
                await externalRepo.delete({ seriesId: In(targets) });
                await manager.getRepository(SeriesEpisode).delete({ seriesId: In(targets) });
                await this.deleteBroadcastsOfSeries(manager, targets);
                await manager.getRepository(SeriesAlias).delete({ seriesId: In(targets) });
                await manager.getRepository(SeriesReservationHint).delete({ seriesId: In(targets) });
                const result = await seriesRepo.delete({ id: In(targets) });
                deleted += typeof result.affected === 'number' ? result.affected : targets.length;
            }
            return deleted;
        });
    }

    /**
     * 削除するシリーズの放送回を消す。別の作品の録画が指している放送回は消さず、その録画の所属へ付け替える
     * (録画の放送回コメントが参照先を失わないようにするため)。どの録画からも指されない放送回だけを削除する
     * @param manager: EntityManager 削除トランザクションのマネージャ
     * @param seriesIds: number[] 削除対象のシリーズ ID (録画を持たないもの)
     */
    private async deleteBroadcastsOfSeries(manager: EntityManager, seriesIds: number[]): Promise<void> {
        const broadcastRepo = manager.getRepository(SeriesBroadcast);
        const linkRepo = manager.getRepository(RecordedSeriesLink);
        const broadcasts = await broadcastRepo.find({ where: { seriesId: In(seriesIds) } });
        const deletable: number[] = [];
        for (let i = 0; i < broadcasts.length; i += SeriesDB.DELETE_CHUNK_SIZE) {
            const chunk = broadcasts.slice(i, i + SeriesDB.DELETE_CHUNK_SIZE);
            const links = await linkRepo.find({ where: { broadcastId: In(chunk.map(b => b.id)) } });
            const linkByBroadcastId = new Map<number, RecordedSeriesLink>();
            for (const link of links) {
                if (link.broadcastId !== null && !linkByBroadcastId.has(link.broadcastId)) {
                    linkByBroadcastId.set(link.broadcastId, link);
                }
            }
            for (const broadcast of chunk) {
                const link = linkByBroadcastId.get(broadcast.id);
                if (link === undefined) {
                    deletable.push(broadcast.id);
                } else {
                    // 指している録画の所属へ移す (削除すると別作品の録画が放送回を失う)
                    await broadcastRepo.update(
                        { id: broadcast.id },
                        { seriesId: link.seriesId, episodeId: link.episodeId },
                    );
                }
            }
        }
        for (let i = 0; i < deletable.length; i += SeriesDB.DELETE_CHUNK_SIZE) {
            await broadcastRepo.delete({ id: In(deletable.slice(i, i + SeriesDB.DELETE_CHUNK_SIZE)) });
        }
    }

    // --- バックアップ / リストア (DBTools 用) ---
    async findAllSeries(): Promise<Series[]> {
        const c = await this.op.getConnection();
        return await c.getRepository(Series).find();
    }
    async findAllEpisodes(): Promise<SeriesEpisode[]> {
        const c = await this.op.getConnection();
        return await c.getRepository(SeriesEpisode).find();
    }
    async findAllLinks(): Promise<RecordedSeriesLink[]> {
        const c = await this.op.getConnection();
        return await c.getRepository(RecordedSeriesLink).find();
    }
    async findAllAliases(): Promise<SeriesAlias[]> {
        const c = await this.op.getConnection();
        return await c.getRepository(SeriesAlias).find();
    }
    async findAllPendingMatches(): Promise<SeriesPendingMatch[]> {
        const c = await this.op.getConnection();
        return await c.getRepository(SeriesPendingMatch).find();
    }
    async findAllHistories(): Promise<SeriesChangeHistory[]> {
        const c = await this.op.getConnection();
        return await c.getRepository(SeriesChangeHistory).find();
    }
    async restoreSeries(items: Series[], sharedRunner?: QueryRunner): Promise<void> {
        try {
            await withRestoreTransaction(this.op, sharedRunner, async queryRunner => {
                await queryRunner.manager.createQueryBuilder().delete().from(ExternalSeriesLink).execute();
                await queryRunner.manager.createQueryBuilder().delete().from(Series).execute();
                for (const item of items) await queryRunner.manager.insert(Series, item);
            });
        } catch (error) {
            this.log.system.error(
                `SeriesDB.restoreSeries error: failed to restore ${items.length} items (rolled back by caller transaction)`,
            );
            this.log.system.error(error);
            throw error;
        }
    }
    async restoreEpisodes(items: SeriesEpisode[], sharedRunner?: QueryRunner): Promise<void> {
        try {
            await withRestoreTransaction(this.op, sharedRunner, async queryRunner => {
                await queryRunner.manager
                    .createQueryBuilder()
                    .update(ExternalSeriesLink)
                    .set({ episodeId: null })
                    .execute();
                await queryRunner.manager.createQueryBuilder().delete().from(SeriesEpisode).execute();
                for (const item of items) await queryRunner.manager.insert(SeriesEpisode, item);
            });
        } catch (error) {
            this.log.system.error(
                `SeriesDB.restoreEpisodes error: failed to restore ${items.length} items (rolled back by caller transaction)`,
            );
            this.log.system.error(error);
            throw error;
        }
    }
    async restoreLinks(items: RecordedSeriesLink[], sharedRunner?: QueryRunner): Promise<void> {
        try {
            await withRestoreTransaction(this.op, sharedRunner, async queryRunner => {
                await queryRunner.manager.createQueryBuilder().delete().from(RecordedSeriesLink).execute();
                for (const item of items) await queryRunner.manager.insert(RecordedSeriesLink, item);
            });
        } catch (error) {
            this.log.system.error(
                `SeriesDB.restoreLinks error: failed to restore ${items.length} items (rolled back by caller transaction)`,
            );
            this.log.system.error(error);
            throw error;
        }
    }
    async restoreAliases(items: SeriesAlias[], sharedRunner?: QueryRunner): Promise<void> {
        try {
            await withRestoreTransaction(this.op, sharedRunner, async queryRunner => {
                await queryRunner.manager.createQueryBuilder().delete().from(SeriesAlias).execute();
                for (const item of items) await queryRunner.manager.insert(SeriesAlias, item);
            });
        } catch (error) {
            this.log.system.error(
                `SeriesDB.restoreAliases error: failed to restore ${items.length} items (rolled back by caller transaction)`,
            );
            this.log.system.error(error);
            throw error;
        }
    }
    async restorePendingMatches(items: SeriesPendingMatch[], sharedRunner?: QueryRunner): Promise<void> {
        try {
            await withRestoreTransaction(this.op, sharedRunner, async queryRunner => {
                await queryRunner.manager.createQueryBuilder().delete().from(SeriesPendingMatch).execute();
                for (const item of items) await queryRunner.manager.insert(SeriesPendingMatch, item);
            });
        } catch (error) {
            this.log.system.error(
                `SeriesDB.restorePendingMatches error: failed to restore ${items.length} items (rolled back by caller transaction)`,
            );
            this.log.system.error(error);
            throw error;
        }
    }
    async restoreHistories(items: SeriesChangeHistory[], sharedRunner?: QueryRunner): Promise<void> {
        try {
            await withRestoreTransaction(this.op, sharedRunner, async queryRunner => {
                await queryRunner.manager.createQueryBuilder().delete().from(SeriesChangeHistory).execute();
                for (const item of items) await queryRunner.manager.insert(SeriesChangeHistory, item);
            });
        } catch (error) {
            this.log.system.error(
                `SeriesDB.restoreHistories error: failed to restore ${items.length} items (rolled back by caller transaction)`,
            );
            this.log.system.error(error);
            throw error;
        }
    }

    async saveReservationHint(value: NewReservationHint): Promise<SeriesReservationHint> {
        const c = await this.op.getConnection();
        const repo = c.getRepository(SeriesReservationHint);
        return await repo.save(repo.create(value));
    }
    async findReservationHintByReserveId(reserveId: number): Promise<SeriesReservationHint | null> {
        const c = await this.op.getConnection();
        return await c.getRepository(SeriesReservationHint).findOne({ where: { reserveId } });
    }
    async deleteReservationHint(id: number): Promise<void> {
        const c = await this.op.getConnection();
        await c.getRepository(SeriesReservationHint).delete({ id });
    }

    public async listSeriesIdsWithLinks(): Promise<number[]> {
        const c = await this.op.getConnection();
        const rows = await c
            .getRepository(RecordedSeriesLink)
            .createQueryBuilder('l')
            .select('l.seriesId', 'seriesId')
            .groupBy('l.seriesId')
            .orderBy('l.seriesId', 'ASC')
            .getRawMany<{ seriesId: number | string }>();
        return rows.map(row => Number(row.seriesId));
    }

    public async listLinksForCommentRepair(seriesId: number): Promise<CommentRepairLinkRow[]> {
        const c = await this.op.getConnection();
        const rows = await c
            .getRepository(RecordedSeriesLink)
            .createQueryBuilder('l')
            .innerJoin(Recorded, 'r', 'r.id = l.recordedId')
            .where('l.seriesId = :seriesId', { seriesId })
            .select('l.recordedId', 'recordedId')
            .addSelect('l.episodeId', 'episodeId')
            .addSelect('l.channelId', 'channelId')
            .addSelect('r.startAt', 'startAt')
            .addSelect('l.broadcastId', 'broadcastId')
            .orderBy('l.recordedId', 'ASC')
            .getRawMany<{
                recordedId: number | string;
                episodeId: number | string | null;
                channelId: number | string;
                startAt: number | string;
                broadcastId: number | string | null;
            }>();
        const toNullableNumber = (value: number | string | null | undefined): number | null =>
            value === null || value === undefined ? null : Number(value);

        return rows.map(row => ({
            recordedId: Number(row.recordedId),
            episodeId: toNullableNumber(row.episodeId),
            channelId: Number(row.channelId),
            startAt: Number(row.startAt),
            broadcastId: toNullableNumber(row.broadcastId),
        }));
    }

    public async listEpisodesBySeriesId(seriesId: number): Promise<SeriesEpisode[]> {
        const c = await this.op.getConnection();
        return await c.getRepository(SeriesEpisode).find({ where: { seriesId }, order: { id: 'ASC' } });
    }

    public async updateLinkBroadcastId(recordedId: number, broadcastId: number | null): Promise<void> {
        const c = await this.op.getConnection();
        await c
            .createQueryBuilder()
            .update(RecordedSeriesLink)
            .set({ broadcastId })
            .where('recordedId = :recordedId', { recordedId })
            .execute();
    }

    public async clearEpisodeCommentIfUnchanged(
        episodeId: number,
        expectedComment: string,
        updatedAt: number,
    ): Promise<boolean> {
        const c = await this.op.getConnection();
        const result = await c
            .createQueryBuilder()
            .update(SeriesEpisode)
            .set({ comment: null, commentSource: null, updatedAt })
            .where('id = :id', { id: episodeId })
            .andWhere('comment = :expectedComment', { expectedComment })
            .andWhere('(commentSource IS NULL OR commentSource <> :manual)', { manual: 'manual' })
            .execute();

        return (result.affected ?? 0) > 0;
    }

    public async restoreEpisodeComment(
        episodeId: number,
        value: { comment: string; commentSource: string | null },
        updatedAt: number,
    ): Promise<boolean> {
        const c = await this.op.getConnection();
        // 空のままの話数だけを戻す (その後ユーザーが書き込んでいれば触らない)
        const result = await c
            .createQueryBuilder()
            .update(SeriesEpisode)
            .set({ comment: value.comment, commentSource: value.commentSource, updatedAt })
            .where('id = :id', { id: episodeId })
            .andWhere('comment IS NULL')
            .andWhere('commentSource IS NULL')
            .execute();

        return (result.affected ?? 0) > 0;
    }

    public async countLinksByBroadcastId(broadcastId: number): Promise<number> {
        const c = await this.op.getConnection();
        return await c.getRepository(RecordedSeriesLink).count({ where: { broadcastId } });
    }
}
