import { inject, injectable } from 'inversify';
import { In, Not } from 'typeorm';
import ExternalDevice from '../../db/entities/ExternalDevice';
import ExternalItem from '../../db/entities/ExternalItem';
import IDBOperator from './IDBOperator';
import IDlnaDB, { DlnaItemPage } from './IDlnaDB';

@injectable()
export default class DlnaDB implements IDlnaDB {
    // SQLite の変数上限に収まるよう、IN 句と一括挿入は分割する
    private static readonly IN_CHUNK_SIZE = 500;
    private static readonly INSERT_CHUNK_SIZE = 100;

    constructor(@inject('IDBOperator') private readonly op: IDBOperator) {}

    public async findItemById(id: number): Promise<ExternalItem | null> {
        const c = await this.op.getConnection();
        return await c.getRepository(ExternalItem).findOne({ where: { id } });
    }

    public async findDeviceById(id: number): Promise<ExternalDevice | null> {
        const c = await this.op.getConnection();

        return await c.getRepository(ExternalDevice).findOne({ where: { id } });
    }

    public async findDeviceByUdn(udn: string): Promise<ExternalDevice | null> {
        const c = await this.op.getConnection();

        return await c.getRepository(ExternalDevice).findOne({ where: { udn } });
    }

    public async findDevices(): Promise<ExternalDevice[]> {
        const c = await this.op.getConnection();

        return await c.getRepository(ExternalDevice).find({ order: { friendlyName: 'ASC', id: 'ASC' } });
    }

    public async saveDevice(device: ExternalDevice): Promise<ExternalDevice> {
        const c = await this.op.getConnection();

        return await c.getRepository(ExternalDevice).save(device);
    }

    public async markDevicesOfflineExcept(foundDeviceIds: number[], now: number): Promise<void> {
        const c = await this.op.getConnection();
        const query = c
            .createQueryBuilder()
            .update(ExternalDevice)
            .set({ online: false, updatedAt: now })
            .where('online = :online', { online: 1 });
        if (foundDeviceIds.length > 0) {
            query.andWhere({ id: Not(In(foundDeviceIds)) });
        }
        await query.execute();
    }

    public async updateDeviceSyncedAt(deviceId: number, now: number): Promise<void> {
        const c = await this.op.getConnection();
        await c
            .createQueryBuilder()
            .update(ExternalDevice)
            .set({ lastSyncedAt: now, updatedAt: now })
            .where('id = :id', { id: deviceId })
            .execute();
    }

    public async findItemPage(
        deviceId: number,
        parentId: string,
        offset: number,
        limit: number,
    ): Promise<DlnaItemPage> {
        const c = await this.op.getConnection();
        const repo = c.getRepository(ExternalItem);
        const where = { deviceId, parentId };
        const [items, total] = await repo.findAndCount({
            where,
            order: { kind: 'ASC', title: 'ASC', id: 'ASC' },
            skip: offset,
            take: limit,
        });

        return { items, total };
    }

    public async findItemsByObjectIds(deviceId: number, objectIds: string[]): Promise<ExternalItem[]> {
        const result: ExternalItem[] = [];
        if (objectIds.length === 0) {
            return result;
        }
        const c = await this.op.getConnection();
        for (let i = 0; i < objectIds.length; i += DlnaDB.IN_CHUNK_SIZE) {
            const chunk = objectIds.slice(i, i + DlnaDB.IN_CHUNK_SIZE);
            const rows = await c.getRepository(ExternalItem).find({
                where: { deviceId, objectId: In(chunk) },
            });
            result.push(...rows);
        }

        return result;
    }

    public async insertItems(items: ExternalItem[]): Promise<void> {
        if (items.length === 0) {
            return;
        }
        const c = await this.op.getConnection();
        for (let i = 0; i < items.length; i += DlnaDB.INSERT_CHUNK_SIZE) {
            await c.getRepository(ExternalItem).insert(items.slice(i, i + DlnaDB.INSERT_CHUNK_SIZE));
        }
    }

    public async updateItems(items: ExternalItem[]): Promise<void> {
        if (items.length === 0) {
            return;
        }
        const c = await this.op.getConnection();
        await c.getRepository(ExternalItem).save(items, { chunk: DlnaDB.INSERT_CHUNK_SIZE });
    }

    public async markItemsSeen(itemIds: number[], syncId: number): Promise<void> {
        if (itemIds.length === 0) {
            return;
        }
        const c = await this.op.getConnection();
        for (let i = 0; i < itemIds.length; i += DlnaDB.IN_CHUNK_SIZE) {
            const chunk = itemIds.slice(i, i + DlnaDB.IN_CHUNK_SIZE);
            await c
                .createQueryBuilder()
                .update(ExternalItem)
                .set({ lastSeenSyncId: syncId, stale: false })
                .where({ id: In(chunk) })
                .execute();
        }
    }

    public async markItemsStaleExcept(deviceId: number, syncId: number): Promise<void> {
        const c = await this.op.getConnection();
        await c
            .createQueryBuilder()
            .update(ExternalItem)
            .set({ stale: true })
            .where('deviceId = :deviceId', { deviceId })
            .andWhere('lastSeenSyncId <> :syncId', { syncId })
            .andWhere('stale = :stale', { stale: 0 })
            .execute();
    }

    public async countItems(deviceId: number, stale: boolean | null): Promise<number> {
        const c = await this.op.getConnection();
        const where: { deviceId: number; stale?: boolean } = { deviceId };
        if (stale !== null) {
            where.stale = stale;
        }

        return await c.getRepository(ExternalItem).count({ where });
    }
}
