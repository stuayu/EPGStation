import { inject, injectable } from 'inversify';
import DtcpCredentialProfile from '../../db/entities/DtcpCredentialProfile';
import IDBOperator from './IDBOperator';
import IDtcpCredentialProfileDB from './IDtcpCredentialProfileDB';

@injectable()
export default class DtcpCredentialProfileDB implements IDtcpCredentialProfileDB {
    constructor(@inject('IDBOperator') private readonly op: IDBOperator) {}

    public async findAll(): Promise<DtcpCredentialProfile[]> {
        const c = await this.op.getConnection();

        return await c.getRepository(DtcpCredentialProfile).find({ order: { id: 'ASC' } });
    }

    public async findById(id: number): Promise<DtcpCredentialProfile | null> {
        const c = await this.op.getConnection();

        return await c.getRepository(DtcpCredentialProfile).findOne({ where: { id } });
    }

    public async findActive(): Promise<DtcpCredentialProfile | null> {
        // 件数は少ないため全件を読んで判定する (真偽値の where 条件は DB 種別で表現が揺れるため使わない)
        const rows = await this.findAll();

        return rows.find(row => row.isActive === true) ?? null;
    }

    public async save(profile: DtcpCredentialProfile): Promise<number> {
        const c = await this.op.getConnection();

        return await c.transaction(async manager => {
            const repo = manager.getRepository(DtcpCredentialProfile);
            if (profile.isActive === true) {
                // 有効にするプロファイル以外の有効フラグを落とす (同一トランザクションで一貫させる)
                const others = (await repo.find()).filter(row => row.isActive === true && row.id !== profile.id);
                for (const row of others) {
                    await repo.update({ id: row.id }, { isActive: false });
                }
            }
            const saved = await repo.save(profile);

            return saved.id;
        });
    }

    public async delete(id: number): Promise<void> {
        const c = await this.op.getConnection();
        await c.getRepository(DtcpCredentialProfile).delete({ id });
    }
}
