import { inject, injectable } from 'inversify';
import SeriesRepairRecord from '../../db/entities/SeriesRepairRecord';
import RecordedSeriesLink from '../../db/entities/RecordedSeriesLink';
import SeriesPendingMatch from '../../db/entities/SeriesPendingMatch';
import { SERIES_REPAIR_STATES } from '../series/SeriesRepairPolicy';
import IDBOperator from './IDBOperator';
import ISeriesRepairStateDB, { SeriesRepairStatePatch } from './ISeriesRepairStateDB';

/**
 * 録画ごとの自動メタデータ修復の状態 (series_repair_state) のデータアクセス層
 */
@injectable()
export default class SeriesRepairStateDB implements ISeriesRepairStateDB {
    constructor(@inject('IDBOperator') private op: IDBOperator) {}

    /**
     * 録画 1 件の修復状態を引く
     * @param recordedId: number
     * @return Promise<SeriesRepairRecord | null>
     */
    public async findByRecordedId(recordedId: number): Promise<SeriesRepairRecord | null> {
        const c = await this.op.getConnection();
        return await c.getRepository(SeriesRepairRecord).findOne({ where: { recordedId } });
    }

    /**
     * 録画 1 件の修復状態を保存する。同時に作られた場合の一意制約違反は既存行を更新して吸収する
     * @param recordedId: number
     * @param patch: SeriesRepairStatePatch
     * @param now: number
     * @return Promise<void>
     */
    public async save(recordedId: number, patch: SeriesRepairStatePatch, now: number): Promise<void> {
        const c = await this.op.getConnection();
        const repo = c.getRepository(SeriesRepairRecord);
        const values = {
            state: patch.state,
            reason: patch.reason,
            attemptCount: patch.attemptCount,
            lastAttemptAt: patch.lastAttemptAt,
            nextAttemptAt: patch.nextAttemptAt,
            updatedAt: now,
        };

        const current = await repo.findOne({ where: { recordedId } });
        if (current !== null) {
            await repo.update({ id: current.id }, values);
            return;
        }
        try {
            await repo.save(repo.create({ recordedId, ...values, createdAt: now }));
        } catch (err) {
            const existing = await repo.findOne({ where: { recordedId } });
            if (existing === null) throw err;
            await repo.update({ id: existing.id }, values);
        }
    }

    /**
     * running のまま残った録画を pending へ戻す
     * @param now: number
     * @return Promise<number>
     */
    public async resetRunning(now: number): Promise<number> {
        const c = await this.op.getConnection();
        const result = await c
            .getRepository(SeriesRepairRecord)
            .createQueryBuilder()
            .update()
            .set({ state: 'pending', updatedAt: now })
            .where('state = :state', { state: 'running' })
            .execute();

        return result.affected ?? 0;
    }

    /**
     * 録画完了・取り込み後の録画を修復の対象として登録する (詳細は ISeriesRepairStateDB)
     * @param recordedId: number
     * @param now: number
     * @return Promise<boolean>
     */
    public async enqueueIfIncomplete(recordedId: number, now: number): Promise<boolean> {
        const c = await this.op.getConnection();
        const link = await c.getRepository(RecordedSeriesLink).findOne({ where: { recordedId } });
        // 手動で確定・紐付けた録画は触らない
        if (link !== null && (link.manualLock === true || link.matchMethod === 'manual')) return false;
        // 話数が決まっている録画は、既存の欠落判定 (バッチ) に任せる。ここでは未紐付け・話数未確定だけを登録する
        if (link !== null && link.episodeId !== null) return false;
        // 紐付けが無い録画は、再判定待ちの未確定キューにある場合だけ登録する。
        // シリーズと関係のない録画 (ニュースなど) まで登録すると、候補にならない行が録画のたびに増える
        if (link === null) {
            const queued = await c.getRepository(SeriesPendingMatch).findOne({ where: { recordedId } });
            if (queued === null) return false;
        }

        const current = await this.findByRecordedId(recordedId);
        if (current !== null && (current.state === 'running' || current.state === 'manual-locked')) return false;
        await this.save(
            recordedId,
            {
                state: 'pending',
                reason: null,
                attemptCount: current?.attemptCount ?? 0,
                lastAttemptAt: current?.lastAttemptAt ?? null,
                nextAttemptAt: null,
            },
            now,
        );
        return true;
    }

    /**
     * 修復状態ごとの件数を返す
     * @return Promise<Record<string, number>>
     */
    public async countByState(): Promise<Record<string, number>> {
        const c = await this.op.getConnection();
        const rows = await c
            .getRepository(SeriesRepairRecord)
            .createQueryBuilder('repair')
            .select('repair.state', 'state')
            .addSelect('COUNT(repair.id)', 'count')
            .groupBy('repair.state')
            .getRawMany<{ state: string; count: number | string }>();

        const result: Record<string, number> = {};
        for (const state of SERIES_REPAIR_STATES) result[state] = 0;
        for (const row of rows) result[row.state] = Number(row.count);

        return result;
    }
}
