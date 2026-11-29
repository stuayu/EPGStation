import { inject, injectable } from 'inversify';
import ExternalSeriesLink from '../../db/entities/ExternalSeriesLink';
import IDBOperator from './IDBOperator';
import IExternalSeriesLinkDB, { AutoExternalSeriesLink } from './IExternalSeriesLinkDB';

@injectable()
export default class ExternalSeriesLinkDB implements IExternalSeriesLinkDB {
    constructor(@inject('IDBOperator') private op: IDBOperator) {}

    public async findByExternalItemId(id: number): Promise<ExternalSeriesLink | null> {
        const db = await this.op.getConnection();
        return await db.getRepository(ExternalSeriesLink).findOne({ where: { externalItemId: id } });
    }

    public async saveAuto(value: AutoExternalSeriesLink, now: number, exists?: boolean): Promise<void> {
        const db = await this.op.getConnection();
        const repo = db.getRepository(ExternalSeriesLink);
        const update = async () =>
            await repo.update(
                { externalItemId: value.externalItemId, manualLock: false },
                { ...value, updatedAt: now },
            );
        const existing = exists ?? (await repo.findOne({ where: { externalItemId: value.externalItemId } })) !== null;
        if (existing) {
            await update();
            return;
        }
        try {
            await repo.insert({ ...value, manualLock: false, createdAt: now, updatedAt: now });
        } catch (error) {
            // 他の処理による同時挿入だけを吸収し、その他の DB エラーは伝える。
            if ((await repo.findOne({ where: { externalItemId: value.externalItemId } })) === null) throw error;
            await update();
        }
    }

    public async deleteAuto(externalItemId: number): Promise<void> {
        const db = await this.op.getConnection();
        await db.getRepository(ExternalSeriesLink).delete({ externalItemId, manualLock: false });
    }
}
