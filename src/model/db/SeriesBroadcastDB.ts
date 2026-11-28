import { In } from 'typeorm';
import { inject, injectable } from 'inversify';
import SeriesBroadcast from '../../db/entities/SeriesBroadcast';
import IDBOperator from './IDBOperator';
import ISeriesBroadcastDB, { SeriesBroadcastSnapshot, SyobocalBroadcastDraft } from './ISeriesBroadcastDB';

/**
 * 放送回 (series_broadcast) のデータアクセス層
 */
@injectable()
export default class SeriesBroadcastDB implements ISeriesBroadcastDB {
    constructor(@inject('IDBOperator') private op: IDBOperator) {}

    public async findById(id: number): Promise<SeriesBroadcast | null> {
        const c = await this.op.getConnection();
        return await c.getRepository(SeriesBroadcast).findOne({ where: { id } });
    }

    public async findByIds(ids: number[]): Promise<SeriesBroadcast[]> {
        if (ids.length === 0) return [];
        const c = await this.op.getConnection();
        return await c.getRepository(SeriesBroadcast).find({ where: { id: In(ids) } });
    }

    /**
     * 放送局 + 放送開始時刻で放送回を保存する (無ければ作成、あれば内容を更新する)。
     * 同じ放送回を別の録画が同時に解決した場合は一意制約で作成が失敗しうるので、
     * その場合は既存行を引き直して更新に切り替える
     * @param value: SyobocalBroadcastDraft 放送回の内容
     * @param now: number 処理時刻 (ms)
     * @return Promise<SeriesBroadcast> 保存後の放送回
     */
    public async upsertFromSyobocal(value: SyobocalBroadcastDraft, now: number): Promise<SeriesBroadcast> {
        const c = await this.op.getConnection();
        const repo = c.getRepository(SeriesBroadcast);
        const find = () => repo.findOne({ where: { channelId: value.channelId, startAt: value.startAt } });

        let current = await find();
        if (current === null) {
            try {
                return await repo.save(
                    repo.create({
                        seriesId: value.seriesId,
                        episodeId: value.episodeId,
                        channelId: value.channelId,
                        startAt: value.startAt,
                        endAt: value.endAt,
                        syobocalPid: value.syobocalPid,
                        syobocalTid: value.syobocalTid,
                        syobocalChId: value.syobocalChId,
                        subTitle: value.subTitle,
                        comment: value.comment,
                        manualComment: null,
                        manualLock: false,
                        airType: value.airType,
                        revision: value.revision,
                        externalUpdatedAt: value.externalUpdatedAt,
                        lastSyncedAt: now,
                        confidence: value.confidence,
                        source: 'syobocal',
                        createdAt: now,
                        updatedAt: now,
                    }),
                );
            } catch (err) {
                // 同時に別の録画が同じ放送回を作った場合は既存行を使う
                current = await find();
                if (current === null) throw err;
            }
        }

        // 手動で確定した放送回は内容を書き換えない (同期できた時刻だけ残す)
        if (current.manualLock === true) {
            await repo.update({ id: current.id }, { lastSyncedAt: now });
            current.lastSyncedAt = now;
            return current;
        }

        await repo.update(
            { id: current.id },
            {
                seriesId: value.seriesId,
                episodeId: value.episodeId,
                endAt: value.endAt,
                syobocalPid: value.syobocalPid,
                syobocalTid: value.syobocalTid,
                syobocalChId: value.syobocalChId,
                subTitle: value.subTitle,
                comment: value.comment,
                airType: value.airType,
                revision: value.revision,
                externalUpdatedAt: value.externalUpdatedAt,
                lastSyncedAt: now,
                confidence: value.confidence,
                source: 'syobocal',
                updatedAt: now,
            },
        );

        return (await find()) ?? current;
    }

    public async findByChannelAndStart(channelId: number, startAt: number): Promise<SeriesBroadcast | null> {
        const c = await this.op.getConnection();
        return await c.getRepository(SeriesBroadcast).findOne({ where: { channelId, startAt } });
    }

    public async updateById(id: number, value: SeriesBroadcastSnapshot): Promise<void> {
        const c = await this.op.getConnection();
        await c.getRepository(SeriesBroadcast).update({ id }, value);
    }

    public async deleteById(id: number): Promise<void> {
        const c = await this.op.getConnection();
        await c.getRepository(SeriesBroadcast).delete({ id });
    }

    public async findAll(): Promise<SeriesBroadcast[]> {
        const c = await this.op.getConnection();
        return await c.getRepository(SeriesBroadcast).find();
    }

    public async restore(items: SeriesBroadcast[]): Promise<void> {
        const c = await this.op.getConnection();
        const queryRunner = c.createQueryRunner();
        await queryRunner.startTransaction();
        try {
            await queryRunner.manager.createQueryBuilder().delete().from(SeriesBroadcast).execute();
            for (const item of items) await queryRunner.manager.insert(SeriesBroadcast, item);
            await queryRunner.commitTransaction();
        } catch (err: any) {
            await queryRunner.rollbackTransaction();
            throw err;
        } finally {
            await queryRunner.release();
        }
    }
}
