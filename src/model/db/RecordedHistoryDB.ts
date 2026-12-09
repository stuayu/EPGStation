import type { QueryRunner } from 'typeorm';
import { withRestoreTransaction } from '../../DBRestoreUtil';
import { inject, injectable } from 'inversify';
import * as apid from '../../../api';
import RecordedHistory from '../../db/entities/RecordedHistory';
import ILogger from '../ILogger';
import ILoggerModel from '../ILoggerModel';
import IPromiseRetry from '../IPromiseRetry';
import IDBOperator from './IDBOperator';
import IRecordedHistoryDB from './IRecordedHistoryDB';

@injectable()
export default class RecordedHistoryDB implements IRecordedHistoryDB {
    private op: IDBOperator;
    private promieRetry: IPromiseRetry;
    private log: ILogger;

    constructor(
        @inject('IDBOperator') op: IDBOperator,
        @inject('IPromiseRetry') promieRetry: IPromiseRetry,
        @inject('ILoggerModel') logger: ILoggerModel,
    ) {
        this.op = op;
        this.promieRetry = promieRetry;
        this.log = logger.getLogger();
    }

    /**
     * バックアップから復元
     * @param items: RecordedHistory[]
     * @return Promise<void>
     */
    public async restore(items: RecordedHistory[], sharedRunner?: QueryRunner): Promise<void> {
        try {
            await withRestoreTransaction(this.op, sharedRunner, async queryRunner => {
                await queryRunner.manager.createQueryBuilder().delete().from(RecordedHistory).execute();
                for (const item of items) await queryRunner.manager.insert(RecordedHistory, item);
            });
        } catch (error) {
            this.log.system.error(`RecordedHistoryDB.restore error: failed to restore ${items.length} items`);
            this.log.system.error(error);
            throw new Error('restore error', { cause: error });
        }
    }
    /**
     * 1件挿入
     * @param program: RecordedHistory
     * @return Promise<apid.RecordedHistoryId> inserted id
     */
    public async insertOnce(program: RecordedHistory): Promise<apid.RecordedHistoryId> {
        const connection = await this.op.getConnection();
        const queryBuilder = connection.createQueryBuilder().insert().into(RecordedHistory).values(program);

        const insertedResult = await this.promieRetry.run(() => {
            return queryBuilder.execute();
        });

        return insertedResult.identifiers[0].id;
    }

    /**
     * 指定した時刻より古い番組を削除
     * @param time: apid.UnixtimeMS
     */
    public async delete(time: apid.UnixtimeMS): Promise<void> {
        const connection = await this.op.getConnection();
        const queryBuilder = connection
            .createQueryBuilder()
            .delete()
            .from(RecordedHistory)
            .where('endAt <= :time', { time: time });

        await this.promieRetry.run(() => {
            return queryBuilder.execute();
        });
    }

    /**
     * 全ての録画履歴情報を取得
     * @return Promise<RecordedHistory[]>
     */
    public async findAll(): Promise<RecordedHistory[]> {
        const connection = await this.op.getConnection();

        const queryBuilder = connection.getRepository(RecordedHistory).createQueryBuilder();

        return await this.promieRetry.run(() => {
            return queryBuilder.getMany();
        });
    }
}
