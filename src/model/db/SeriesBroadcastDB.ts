import { EntityManager, In, Not } from 'typeorm';
import { inject, injectable } from 'inversify';
import RecordedSeriesLink from '../../db/entities/RecordedSeriesLink';
import SeriesBroadcast from '../../db/entities/SeriesBroadcast';
import IDBOperator from './IDBOperator';
import ISeriesBroadcastDB, {
    FillLinkMissingInput,
    FillLinkMissingResult,
    SeriesBroadcastSnapshot,
    SyobocalBroadcastDraft,
} from './ISeriesBroadcastDB';
import type { SaveSeriesLink } from './ISeriesDB';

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

    public async listBySeriesId(seriesId: number): Promise<SeriesBroadcast[]> {
        const c = await this.op.getConnection();
        return await c.getRepository(SeriesBroadcast).find({ where: { seriesId }, order: { startAt: 'ASC' } });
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
                return await repo.save(repo.create(SeriesBroadcastDB.toInsertValues(value, now)));
            } catch (err) {
                // 同時に別の録画が同じ放送回を作った場合は既存行を使う
                current = await find();
                if (current === null) throw err;
            }
        }

        if (current.seriesId !== value.seriesId || current.episodeId !== value.episodeId) {
            throw new Error('SeriesBroadcastOwnershipConflict');
        }
        // 手動で確定した放送回は内容を書き換えない (同期できた時刻だけ残す)
        if (current.manualLock === true) {
            await repo.update({ id: current.id }, { lastSyncedAt: now });
            current.lastSyncedAt = now;
            return current;
        }

        // 修復経路は所属を変更しない。読み取り後に所属が変わった場合も上書きしない。
        const result = await repo
            .createQueryBuilder()
            .update()
            .set(SeriesBroadcastDB.toSyncValues(value, now))
            .where('id = :id AND seriesId = :seriesId', { id: current.id, seriesId: value.seriesId })
            .andWhere(value.episodeId === null ? 'episodeId IS NULL' : 'episodeId = :episodeId', {
                episodeId: value.episodeId,
            })
            .andWhere('manualLock = :manualLock', { manualLock: false })
            .execute();
        if (result.affected !== 1) throw new Error('SeriesBroadcastOwnershipConflict');

        return (await find()) ?? current;
    }

    /**
     * 録画リンクと放送回を 1 トランザクションで保存する (解決経路の本体)。
     * 所属の食い違い時の扱いは ISeriesBroadcastDB.saveLinkWithBroadcast() の定義どおり
     * @param link: 録画リンク (broadcastId は決めた結果で入れる)
     * @param broadcast: 放送回の内容。null なら放送回を作らない
     * @param now: number 処理時刻 (ms)
     * @return Promise<RecordedSeriesLink> 保存後の録画リンク
     */
    public async saveLinkWithBroadcast(
        link: Omit<SaveSeriesLink, 'broadcastId'>,
        broadcast: SyobocalBroadcastDraft | null,
        now: number,
    ): Promise<RecordedSeriesLink> {
        const c = await this.op.getConnection();
        return await c.transaction(async manager => {
            const linkRepo = manager.getRepository(RecordedSeriesLink);
            const broadcastId =
                broadcast === null ? null : await this.upsertInTransaction(manager, link.recordedId, broadcast, now);
            const current = await linkRepo.findOne({ where: { recordedId: link.recordedId } });

            return await linkRepo.save(
                linkRepo.create({
                    ...current,
                    ...link,
                    broadcastId,
                    createdAt: current?.createdAt ?? link.createdAt,
                }),
            );
        });
    }

    /**
     * トランザクション内で放送回を保存し、録画が指す放送回 ID を返す。
     * 既存の放送回の所属 (seriesId または episodeId) が違う場合:
     *  - 手動確定 (放送回の manualLock、または同じ放送回を指す別録画の手動リンク) なら書き換えず、null を返す
     *  - そうでなければ放送回の所属と内容を移し、所属の異なる録画リンクを放送回から外す
     * 所属が同じ場合は内容を更新する (手動確定の放送回は同期時刻だけ更新する)
     * @param manager: EntityManager トランザクションのマネージャ
     * @param recordedId: number 解決中の録画 ID (自分自身のリンクは判定から除く)
     * @param value: SyobocalBroadcastDraft 放送回の内容
     * @param now: number 処理時刻 (ms)
     * @return Promise<number | null> 録画が指す放送回 ID。指さない場合は null
     */
    private async upsertInTransaction(
        manager: EntityManager,
        recordedId: number,
        value: SyobocalBroadcastDraft,
        now: number,
    ): Promise<number | null> {
        const repo = manager.getRepository(SeriesBroadcast);
        const linkRepo = manager.getRepository(RecordedSeriesLink);
        const find = () => {
            const query = repo
                .createQueryBuilder('broadcast')
                .where('broadcast.channelId = :channelId AND broadcast.startAt = :startAt', value);
            if (manager.connection.options.type === 'mysql') query.setLock('pessimistic_write');
            return query.getOne();
        };

        let current = await find();
        if (current === null) {
            try {
                const created = await repo.save(repo.create(SeriesBroadcastDB.toInsertValues(value, now)));
                return created.id;
            } catch (err) {
                // 同時に別の録画が同じ放送回を作った場合は既存行を使う
                current = await find();
                if (current === null) throw err;
            }
        }

        if (current.seriesId !== value.seriesId || current.episodeId !== value.episodeId) {
            const manualLink = await linkRepo.count({
                where: { broadcastId: current.id, manualLock: true, recordedId: Not(recordedId) },
            });
            if (current.manualLock === true || manualLink > 0) {
                // 手動で確定した所属は書き換えない。この録画は放送回を指さない
                await repo.update({ id: current.id }, { lastSyncedAt: now });
                return null;
            }

            await repo.update({ id: current.id }, SeriesBroadcastDB.toSyncValues(value, now));
            // 放送回の所属が移るので、旧い所属の録画がこの放送回を指したままにしない
            await linkRepo
                .createQueryBuilder()
                .update()
                .set({ broadcastId: null })
                .where('broadcastId = :broadcastId', { broadcastId: current.id })
                .andWhere(
                    '(seriesId <> :seriesId OR episodeId <> :episodeId OR (episodeId IS NULL AND :episodeId IS NOT NULL) OR (episodeId IS NOT NULL AND :episodeId IS NULL))',
                    { seriesId: value.seriesId, episodeId: value.episodeId },
                )
                .andWhere('recordedId <> :recordedId', { recordedId })
                .execute();

            return current.id;
        }

        // 手動で確定した放送回は内容を書き換えない (同期できた時刻だけ残す)
        if (current.manualLock === true) {
            await repo.update({ id: current.id }, { lastSyncedAt: now });
            return current.id;
        }

        await repo.update({ id: current.id }, SeriesBroadcastDB.toSyncValues(value, now));

        return current.id;
    }

    /**
     * 録画リンクの欠落項目 (話数・放送回) を、読み直し・CAS (更新時刻の一致) つきで埋める。
     * 所属が違う既存の放送回は書き換えない (この録画は放送回を指さず broadcastSkipped にする)。
     * 手動確定の録画リンク・手動の所属は触らない (manualLock / matchMethod: manual は conflict)
     * @param value: FillLinkMissingInput
     * @return Promise<FillLinkMissingResult>
     */
    public async fillLinkMissing(value: FillLinkMissingInput): Promise<FillLinkMissingResult> {
        const c = await this.op.getConnection();
        const conflict = new Error('SeriesRepairLinkConflict');
        try {
            return await c.transaction(async manager => {
                const linkRepo = manager.getRepository(RecordedSeriesLink);
                const current = await linkRepo.findOne({
                    where: { recordedId: value.recordedId },
                    ...(manager.connection.options.type === 'mysql'
                        ? { lock: { mode: 'pessimistic_write' as const } }
                        : {}),
                });
                const { expected } = value;
                if (
                    current === null ||
                    current.manualLock === true ||
                    current.matchMethod === 'manual' ||
                    current.seriesId !== expected.seriesId ||
                    (current.episodeId ?? null) !== (expected.episodeId ?? null) ||
                    (current.broadcastId ?? null) !== (expected.broadcastId ?? null) ||
                    Number(current.updatedAt) !== Number(expected.updatedAt)
                ) {
                    throw conflict;
                }
                // 話数は欠落している場合だけ埋める (既に値がある話数は付け替えない)
                if (value.episodeId !== null && current.episodeId !== null) throw conflict;
                const episodeId = value.episodeId ?? current.episodeId;

                let broadcastId: number | null = null;
                let broadcastSkipped = false;
                if (value.broadcast !== null && current.broadcastId === null) {
                    const repo = manager.getRepository(SeriesBroadcast);
                    const draft = { ...value.broadcast, seriesId: current.seriesId, episodeId };
                    const existing = await repo.findOne({
                        where: { channelId: draft.channelId, startAt: draft.startAt },
                    });
                    if (existing === null) {
                        const created = await repo.save(
                            repo.create(SeriesBroadcastDB.toInsertValues(draft, value.now)),
                        );
                        broadcastId = created.id;
                    } else if (
                        existing.seriesId === draft.seriesId &&
                        (existing.episodeId ?? null) === (draft.episodeId ?? null)
                    ) {
                        // 同じ作品・同じ話数の放送回なら指すだけ (放送回の内容は変えない)
                        broadcastId = existing.id;
                    } else {
                        // 別の作品・別の話数の放送回は書き換えない
                        broadcastSkipped = true;
                    }
                }

                if (episodeId === current.episodeId && broadcastId === null) {
                    return { kind: 'written', broadcastSkipped };
                }

                const result = await linkRepo
                    .createQueryBuilder()
                    .update()
                    .set({ episodeId, broadcastId: broadcastId ?? current.broadcastId, updatedAt: value.now })
                    .where('recordedId = :recordedId', { recordedId: value.recordedId })
                    .andWhere('updatedAt = :updatedAt', { updatedAt: current.updatedAt })
                    .andWhere('manualLock = :manualLock', { manualLock: false })
                    .execute();
                if (result.affected !== 1) throw conflict;

                return { kind: 'written', broadcastSkipped };
            });
        } catch (err) {
            if (err === conflict) return { kind: 'conflict' };
            throw err;
        }
    }

    /**
     * 放送回の新規行の値を作る
     * @param value: SyobocalBroadcastDraft
     * @param now: number
     * @return Partial<SeriesBroadcast>
     */
    private static toInsertValues(value: SyobocalBroadcastDraft, now: number): Partial<SeriesBroadcast> {
        return {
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
        };
    }

    /**
     * 既存の放送回を放送予定の内容で更新する値を作る (所属を含む)
     * @param value: SyobocalBroadcastDraft
     * @param now: number
     * @return Partial<SeriesBroadcast>
     */
    private static toSyncValues(value: SyobocalBroadcastDraft, now: number): Partial<SeriesBroadcast> {
        return {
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
        };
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
