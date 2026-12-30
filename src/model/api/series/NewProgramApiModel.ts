import { inject, injectable } from 'inversify';
import * as apid from '../../../../api';
import IChannelDB from '../../db/IChannelDB';
import IProgramDB from '../../db/IProgramDB';
import ISeriesDB from '../../db/ISeriesDB';
import { detectNewPrograms, NEW_PROGRAM_WINDOW_MS, NEW_PROGRAM_LOOKBACK_MS } from '../../series/NewProgramDetector';
import INewProgramApiModel from './INewProgramApiModel';

/**
 * 新番組の候補 (C5)。番組表の [新] の記号と、保存済みの初回放送だけで組み立てる。
 * 外部 (しょぼいカレンダー・Annict) へは問い合わせない。録画予約・ルールも作らない
 */
@injectable()
export default class NewProgramApiModel implements INewProgramApiModel {
    constructor(
        @inject('IProgramDB') private programDB: IProgramDB,
        @inject('ISeriesDB') private seriesDB: ISeriesDB,
        @inject('IChannelDB') private channelDB: IChannelDB,
    ) {}

    public async list(): Promise<apid.NewProgramList> {
        const now = Date.now();
        const from = now - NEW_PROGRAM_LOOKBACK_MS;
        const to = now + NEW_PROGRAM_WINDOW_MS;
        const [programs, broadcasts, channels] = await Promise.all([
            this.programDB.findNewMarkedPrograms(from, to),
            this.seriesDB.listFirstBroadcastsInRange(from, to),
            this.channelDB.findAll(),
        ]);

        const items = detectNewPrograms({
            now,
            programs: programs.map(p => ({
                programId: Number(p.id),
                channelId: Number(p.channelId),
                name: p.name,
                startAt: Number(p.startAt),
                endAt: Number(p.endAt),
            })),
            broadcasts: broadcasts.map(b => ({
                seriesId: b.seriesId,
                seriesTitle: b.seriesTitle,
                channelId: b.channelId,
                startAt: b.startAt,
                airType: b.airType,
            })),
            channelNames: new Map<number, string>(channels.map(c => [Number(c.id), c.name])),
        });

        return {
            windowFrom: from,
            windowTo: to,
            items: items.map(x => ({
                title: x.title,
                keyword: x.keyword,
                channelId: x.channelId,
                channelName: x.channelName,
                startAt: x.startAt,
                programId: x.programId,
                seriesId: x.seriesId,
                sources: x.sources,
            })),
        };
    }
}
