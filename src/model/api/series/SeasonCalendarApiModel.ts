import { inject, injectable } from 'inversify';
import * as apid from '../../../../api';
import IChannelDB from '../../db/IChannelDB';
import ISeriesDB from '../../db/ISeriesDB';
import { isFeatureEnabled } from '../../FeatureFlags';
import IConfiguration from '../../IConfiguration';
import ISeriesTotalEpisodes from '../../series/ISeriesTotalEpisodes';
import { analyzeSeriesContinuity } from '../../series/SeriesContinuity';
import { buildSeasonCalendar, seasonOf, SeasonName } from '../../series/SeasonCalendar';
import ISeasonCalendarApiModel from './ISeasonCalendarApiModel';
import ISeriesImageModel from './ISeriesImageModel';

/**
 * 今期番組のカレンダー (C4)。保存済みのシリーズ・放送回・録画・局の一覧だけで組み立てる。
 * 欠番の数は録画一覧と放送予定の総話数から、MissingEpisodeApiModel と同じ判定 (analyzeSeriesContinuity) で求める。
 * 外部への問い合わせ (しょぼいカレンダー・Annict) はしない
 */
@injectable()
export default class SeasonCalendarApiModel implements ISeasonCalendarApiModel {
    constructor(
        @inject('IConfiguration') private config: IConfiguration,
        @inject('ISeriesDB') private seriesDB: ISeriesDB,
        @inject('IChannelDB') private channelDB: IChannelDB,
        @inject('ISeriesImageModel') private imageModel: ISeriesImageModel,
        @inject('ISeriesTotalEpisodes') private totalEpisodes: ISeriesTotalEpisodes,
    ) {}

    public async get(seasonYear?: number, seasonName?: SeasonName): Promise<apid.SeasonCalendar> {
        this.enabled();
        if ((seasonYear === undefined) !== (seasonName === undefined)) throw new Error('SeasonParameterIsInvalid');
        const season =
            seasonYear === undefined || seasonName === undefined ? seasonOf(Date.now()) : { seasonYear, seasonName };

        const seriesRows = await this.seriesDB.listSeriesInSeason(season.seasonYear, season.seasonName);
        const ids = seriesRows.map(x => x.id);
        const [recordedMap, broadcastRows, channels, images] = await Promise.all([
            this.seriesDB.listRecordedForSeriesIds(ids),
            this.seriesDB.listBroadcastsForSeriesIds(ids),
            this.channelDB.findAll(),
            this.imageModel.getInfoMap(ids).catch(() => new Map()),
        ]);

        const series = await Promise.all(
            seriesRows.map(async s => {
                const rows = recordedMap.get(s.id) ?? [];
                const totalEpisodesBySeason = await this.totalEpisodes.resolve(s).catch(() => undefined);
                const continuity = analyzeSeriesContinuity(rows, { totalEpisodesBySeason, now: Date.now() });
                return {
                    seriesId: s.id,
                    title: s.title,
                    titleKana: s.titleKana,
                    recordedCount: rows.length,
                    missingEpisodeCount: continuity.missingEpisodes.length,
                    hasImage: images.has(s.id),
                };
            }),
        );

        // 放送局の名前は保存済みの局一覧にある局だけ引く (無ければ局不明)
        const channelNames = new Map<number, string>(channels.map(c => [Number(c.id), c.name]));
        const result = buildSeasonCalendar(
            series,
            broadcastRows.map(b => ({
                seriesId: b.seriesId,
                channelId: b.channelId,
                startAt: b.startAt,
                airType: b.airType,
            })),
            channelNames,
        );
        return { season, days: result.days, unknownChannel: result.unknownChannel };
    }

    private enabled(): void {
        if (!isFeatureEnabled(this.config.getConfig(), 'seriesLibrary'))
            throw new Error('SeriesLibraryFeatureIsDisabled');
    }
}
