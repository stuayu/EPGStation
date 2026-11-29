import { createHash } from 'crypto';
import { inject, injectable } from 'inversify';
import { In, MoreThan } from 'typeorm';
import Channel from '../../../db/entities/Channel';
import ExternalItem from '../../../db/entities/ExternalItem';
import ExternalSeriesLink from '../../../db/entities/ExternalSeriesLink';
import Series from '../../../db/entities/Series';
import SeriesBroadcast from '../../../db/entities/SeriesBroadcast';
import SeriesEpisode from '../../../db/entities/SeriesEpisode';
import IDBOperator from '../../db/IDBOperator';
import IExternalSeriesLinkDB from '../../db/IExternalSeriesLinkDB';
import ILoggerModel from '../../ILoggerModel';
import { parseSeriesInfo } from '../../series/SeriesNormalizer';
import IExternalSeriesLinkModel from './IExternalSeriesLinkModel';

type SourceFields = Pick<ExternalItem, 'title' | 'startAt' | 'channelName' | 'durationSec'>;
const MATCH_VERSION = 2;
const CHUNK_SIZE = 400;

/** 照合規則と照合元の各フィールドを区別できる形式でハッシュ化する。 */
export function sourceHash(item: SourceFields): string {
    return createHash('sha256')
        .update(JSON.stringify([MATCH_VERSION, item.title, item.startAt, item.channelName, item.durationSec]))
        .digest('hex');
}

function channelKey(name: string): string {
    return name
        .normalize('NFKC')
        .toLocaleLowerCase('ja-JP')
        .replace(/[\s\u3000]+/gu, '')
        .trim();
}

function chunks<T>(values: T[]): T[][] {
    const unique = [...new Set(values)];
    const result: T[][] = [];
    for (let i = 0; i < unique.length; i += CHUNK_SIZE) result.push(unique.slice(i, i + CHUNK_SIZE));
    return result;
}

/** 外部録画を既存シリーズにのみ紐付ける。 */
@injectable()
export default class ExternalSeriesLinkModel implements IExternalSeriesLinkModel {
    constructor(
        @inject('IDBOperator') private readonly op: IDBOperator,
        @inject('IExternalSeriesLinkDB') private readonly links: IExternalSeriesLinkDB,
        @inject('ILoggerModel') private readonly logger: ILoggerModel,
    ) {}

    public async linkDevice(deviceId: number): Promise<void> {
        const connection = await this.op.getConnection();
        const channels = await connection.getRepository(Channel).find();
        const channelIds = new Map<string, number[]>();
        for (const channel of channels) {
            const key = channelKey(channel.name);
            if (key === '') continue;
            const ids = channelIds.get(key) ?? [];
            ids.push(channel.id);
            channelIds.set(key, ids);
        }
        const items = connection.getRepository(ExternalItem);
        const series = connection.getRepository(Series);
        const broadcasts = connection.getRepository(SeriesBroadcast);
        const episodes = connection.getRepository(SeriesEpisode);
        const linkRepo = connection.getRepository(ExternalSeriesLink);
        let lastId = 0;
        for (;;) {
            const page = await items.find({
                where: { deviceId, kind: 'item', stale: false, id: MoreThan(lastId) },
                order: { id: 'ASC' },
                take: 500,
            });
            if (page.length === 0) break;
            lastId = page[page.length - 1].id;
            const currentLinks: ExternalSeriesLink[] = [];
            for (const ids of chunks(page.map(item => item.id))) {
                currentLinks.push(...(await linkRepo.find({ where: { externalItemId: In(ids) } })));
            }
            const linkByItem = new Map(currentLinks.map(link => [link.externalItemId, link]));
            const parsed = new Map(page.map(item => [item.id, parseSeriesInfo(item.title)]));
            const broadcastRows: SeriesBroadcast[] = [];
            const channelValues = page.flatMap(item => {
                const ids = item.channelName === null ? undefined : channelIds.get(channelKey(item.channelName));
                return ids?.length === 1 && item.startAt !== null ? ids : [];
            });
            const times = page.flatMap(item => (item.startAt === null ? [] : [item.startAt]));
            for (const ids of chunks(channelValues)) {
                for (const starts of chunks(times)) {
                    broadcastRows.push(
                        ...(await broadcasts.find({ where: { channelId: In(ids), startAt: In(starts) } })),
                    );
                }
            }
            const seriesRows: Series[] = [];
            const titles = [...parsed.values()].map(value => value.normalizedTitle).filter(Boolean);
            for (const values of chunks(titles)) {
                seriesRows.push(...(await series.find({ where: { normalizedTitle: In(values) } })));
            }
            const referencedIds = [
                ...currentLinks.map(link => link.seriesId),
                ...broadcastRows.map(row => row.seriesId),
            ].filter((id): id is number => typeof id === 'number');
            for (const ids of chunks(referencedIds)) {
                seriesRows.push(...(await series.find({ where: { id: In(ids) } })));
            }
            const seriesById = new Map(seriesRows.map(row => [row.id, row]));
            const episodeRows: SeriesEpisode[] = [];
            for (const ids of chunks([...seriesById.keys()])) {
                episodeRows.push(...(await episodes.find({ where: { seriesId: In(ids) } })));
            }
            const episodeById = new Map(episodeRows.map(row => [row.id, row]));
            for (const item of page) {
                const current = linkByItem.get(item.id);
                const valid =
                    current !== undefined &&
                    seriesById.has(current.seriesId) &&
                    (current.episodeId == null || episodeById.get(current.episodeId)?.seriesId === current.seriesId);
                if (current?.manualLock) {
                    if (!valid)
                        this.logger
                            ?.getLogger()
                            .system.warn(`外部シリーズの手動リンク先が存在しません (externalItemId=${item.id})`);
                    continue;
                }
                const hash = sourceHash(item);
                if (valid && current.sourceHash === hash && current.confidence >= 0.95 && current.episodeId != null)
                    continue;
                const info = parsed.get(item.id)!;
                let seriesId: number | null = null;
                let confidence = 0.85;
                let matchMethod: 'title' | 'broadcast' = 'title';
                const ids = item.channelName === null ? undefined : channelIds.get(channelKey(item.channelName));
                if (ids?.length === 1 && item.startAt !== null) {
                    const matches = broadcastRows.filter(
                        row => row.channelId === ids[0] && row.startAt === item.startAt,
                    );
                    if (matches.length === 1 && seriesById.has(matches[0].seriesId)) {
                        seriesId = matches[0].seriesId;
                        confidence = 0.95;
                        matchMethod = 'broadcast';
                    }
                }
                if (seriesId === null && info.normalizedTitle !== '') {
                    const matches = [...seriesById.values()].filter(
                        row => row.normalizedTitle === info.normalizedTitle,
                    );
                    if (matches.length === 1) seriesId = matches[0].id;
                }
                if (seriesId === null) {
                    if (current !== undefined) await this.links.deleteAuto(item.id);
                    continue;
                }
                let episodeId: number | null = null;
                if (info.episodeNumber !== null) {
                    const matches = episodeRows.filter(
                        row =>
                            row.seriesId === seriesId &&
                            row.seasonNumber === info.seasonNumber &&
                            row.episodeNumber === info.episodeNumber,
                    );
                    if (matches.length === 1) episodeId = matches[0].id;
                }
                const value = {
                    externalItemId: item.id,
                    seriesId,
                    episodeId,
                    matchMethod,
                    confidence,
                    sourceHash: hash,
                };
                if (
                    current !== undefined &&
                    current.seriesId === seriesId &&
                    current.episodeId === episodeId &&
                    current.matchMethod === matchMethod &&
                    current.confidence === confidence &&
                    current.sourceHash === hash
                )
                    continue;
                await this.links.saveAuto(value, Date.now(), current !== undefined);
            }
        }
    }
}
