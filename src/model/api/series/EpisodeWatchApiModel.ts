import { inject, injectable } from 'inversify';
import * as apid from '../../../../api';
import EpisodeWatchState from '../../../db/entities/EpisodeWatchState';
import SeriesEpisode from '../../../db/entities/SeriesEpisode';
import { WatchStatus } from '../../../db/entities/WatchHistory';
import IEpisodeWatchStateDB, { EpisodeHistoryRow } from '../../db/IEpisodeWatchStateDB';
import ISeriesDB from '../../db/ISeriesDB';
import { isFeatureEnabled } from '../../FeatureFlags';
import IConfiguration from '../../IConfiguration';
import { EpisodeFileWatchInput, EpisodeManualWatchInput, summarizeEpisodeWatch } from '../../series/EpisodeWatchStatus';
import IRecordedApiModel from '../recorded/IRecordedApiModel';
import IEpisodeWatchApiModel from './IEpisodeWatchApiModel';

/**
 * 話数単位の視聴状態 API の本体。
 * 状態の算出は EpisodeWatchStatus.summarizeEpisodeWatch() に任せ、ここは DB の行を集めて話数ごとに分けるだけ。
 */
@injectable()
export default class EpisodeWatchApiModel implements IEpisodeWatchApiModel {
    constructor(
        @inject('IConfiguration') private readonly configuration: IConfiguration,
        @inject('IEpisodeWatchStateDB') private readonly db: IEpisodeWatchStateDB,
        @inject('ISeriesDB') private readonly seriesDB: ISeriesDB,
        @inject('IRecordedApiModel') private readonly recordedApiModel: IRecordedApiModel,
    ) {}

    /**
     * @inheritdoc
     */
    public async getSeriesEpisodeWatch(
        seriesId: number,
        userId: number | null,
    ): Promise<apid.SeriesEpisodeWatchResult | null> {
        this.enabled();
        if (!(await this.seriesDB.getSeries(seriesId))) return null;
        const [episodes, histories, manuals] = await Promise.all([
            this.db.findEpisodesBySeriesId(seriesId),
            this.db.findHistoryRows(seriesId),
            this.db.findManualStates(userId, null),
        ]);
        const historyIndex = EpisodeWatchApiModel.groupHistories(histories);
        const manualIndex = EpisodeWatchApiModel.groupManuals(manuals);
        const items = episodes.map(episode => this.toItem(episode, historyIndex, manualIndex));
        items.sort((a, b) => EpisodeWatchApiModel.compareNumber(a.number, b.number));

        return { seriesId, episodes: items };
    }

    /**
     * @inheritdoc
     */
    public async listEpisodeWatch(
        option: { offset: number; limit: number; status?: WatchStatus; isHalfWidth: boolean },
        userId: number | null,
    ): Promise<apid.EpisodeWatchRecords> {
        this.enabled();
        const [histories, manuals] = await Promise.all([
            this.db.findHistoryRows(null),
            this.db.findManualStates(userId, null),
        ]);
        const historyIndex = EpisodeWatchApiModel.groupHistories(histories);
        const manualIndex = EpisodeWatchApiModel.groupManuals(manuals);
        const episodeIds = [...new Set([...historyIndex.keys(), ...manualIndex.keys()])];
        const episodes = await this.db.findEpisodesByIds(episodeIds);
        const titles = new Map(
            (await this.db.findSeriesTitles([...new Set(episodes.map(e => e.seriesId))])).map(s => [s.id, s.title]),
        );

        let items = episodes.map(episode => this.toItem(episode, historyIndex, manualIndex));
        if (typeof option.status !== 'undefined') items = items.filter(item => item.status === option.status);
        items.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
        const total = items.length;
        const page = items.slice(option.offset, option.offset + option.limit);

        // 同じ録画を複数の話数が指すことは無いが、同一ページ内での重複取得は避ける
        const recordedIndex = new Map<number, apid.RecordedItem | null>();
        for (const id of new Set(page.flatMap(item => (item.bestRecordedId === null ? [] : [item.bestRecordedId])))) {
            recordedIndex.set(id, await this.recordedApiModel.get(id, option.isHalfWidth).catch(() => null));
        }

        return {
            total,
            records: page.map(item => ({
                ...item,
                seriesTitle: titles.get(item.seriesId) ?? null,
                recorded: item.bestRecordedId === null ? null : (recordedIndex.get(item.bestRecordedId) ?? null),
            })),
        };
    }

    /**
     * @inheritdoc
     */
    public async setEpisodeWatch(
        episodeId: number,
        status: apid.PutEpisodeWatchOption['status'],
        userId: number | null,
    ): Promise<apid.SeriesEpisodeWatch | null> {
        this.enabled();
        if (status !== 'watched' && status !== 'unwatched') throw new Error('InvalidRequestBody');
        const episode = await this.seriesDB.findEpisodeById(episodeId);
        if (!episode) return null;
        const saved = await this.db.upsertManual({ episodeId, userId, status, now: Date.now() });
        const histories = await this.db.findHistoryRows(episode.seriesId);
        const historyIndex = EpisodeWatchApiModel.groupHistories(histories);
        const manualIndex = new Map<number, EpisodeWatchState[]>([[episodeId, [saved]]]);

        return this.toItem(episode, historyIndex, manualIndex);
    }

    private enabled(): void {
        if (!isFeatureEnabled(this.configuration.getConfig(), 'watchHistory'))
            throw new Error('WatchHistoryFeatureIsDisabled');
    }

    private toItem(
        episode: SeriesEpisode,
        histories: Map<number, EpisodeHistoryRow[]>,
        manuals: Map<number, EpisodeWatchState[]>,
    ): apid.SeriesEpisodeWatch {
        const files: EpisodeFileWatchInput[] = (histories.get(episode.id) ?? []).map(h => ({
            recordedId: h.recordedId,
            videoFileId: h.videoFileId,
            status: h.status,
            position: h.position,
            duration: h.duration,
            updatedAt: h.updatedAt,
        }));
        const manualRows = manuals.get(episode.id) ?? [];
        const latest = manualRows.reduce<EpisodeWatchState | null>(
            (acc, row) => (acc === null || Number(row.updatedAt) > Number(acc.updatedAt) ? row : acc),
            null,
        );
        const manual: EpisodeManualWatchInput | null =
            latest === null ? null : { status: latest.status, updatedAt: Number(latest.updatedAt) };
        const summary = summarizeEpisodeWatch(files, manual);

        return {
            episodeId: episode.id,
            seriesId: episode.seriesId,
            number: episode.episodeNumber === null ? null : Number(episode.episodeNumber),
            title: episode.title ?? null,
            status: summary.status,
            autoStatus: summary.autoStatus,
            manual: summary.manual,
            progress: summary.progress,
            position: summary.position,
            duration: summary.duration,
            bestRecordedId: summary.bestRecordedId,
            bestVideoFileId: summary.bestVideoFileId,
            updatedAt: summary.updatedAt,
        };
    }

    private static groupHistories(rows: EpisodeHistoryRow[]): Map<number, EpisodeHistoryRow[]> {
        const result = new Map<number, EpisodeHistoryRow[]>();
        for (const row of rows) {
            const list = result.get(row.episodeId) ?? [];
            list.push(row);
            result.set(row.episodeId, list);
        }

        return result;
    }

    private static groupManuals(rows: EpisodeWatchState[]): Map<number, EpisodeWatchState[]> {
        const result = new Map<number, EpisodeWatchState[]>();
        for (const row of rows) {
            const list = result.get(row.episodeId) ?? [];
            list.push(row);
            result.set(row.episodeId, list);
        }

        return result;
    }

    // 話数番号の昇順。不明 (null) は最後
    private static compareNumber(a: number | null, b: number | null): number {
        if (a === null && b === null) return 0;
        if (a === null) return 1;
        if (b === null) return -1;

        return a - b;
    }
}
