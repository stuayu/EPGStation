'use strict';

require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const { DataSource, EntitySchema } = require('typeorm');
const { withRestoreTransaction } = require('../../dist/DBRestoreUtil');

const createTable = (name, tableName) =>
    new EntitySchema({
        name,
        tableName,
        columns: {
            id: { type: Number, primary: true },
            value: { type: String },
        },
    });
const Rule = createTable('RestoreRule', 'restore_rule');
const Reserve = createTable('RestoreReserve', 'restore_reserve');

test('SQLite の共有復元 transaction は後段の失敗時に全テーブルの既存行を保つ', async () => {
    const dataSource = new DataSource({
        type: 'better-sqlite3',
        database: ':memory:',
        entities: [Rule, Reserve],
        synchronize: true,
        logging: false,
    });
    await dataSource.initialize();
    try {
        await dataSource.manager.insert(Rule, { id: 1, value: 'old-rule' });
        await dataSource.manager.insert(Reserve, { id: 1, value: 'old-reserve' });
        const queryRunner = dataSource.createQueryRunner();
        await queryRunner.startTransaction();
        try {
            await withRestoreTransaction(undefined, queryRunner, async runner => {
                await runner.manager.createQueryBuilder().delete().from(Rule).execute();
                await runner.manager.insert(Rule, { id: 2, value: 'new-rule' });
            });
            await assert.rejects(
                withRestoreTransaction(undefined, queryRunner, async runner => {
                    await runner.manager.createQueryBuilder().delete().from(Reserve).execute();
                    await runner.manager.insert(Reserve, { id: 2, value: null });
                }),
            );
            await queryRunner.rollbackTransaction();
        } finally {
            await queryRunner.release();
        }

        assert.deepEqual(await dataSource.manager.find(Rule), [{ id: 1, value: 'old-rule' }]);
        assert.deepEqual(await dataSource.manager.find(Reserve), [{ id: 1, value: 'old-reserve' }]);
    } finally {
        await dataSource.destroy();
    }
});

test('ReserveDB の実復元メソッドが共有 transaction 内で動き、後段失敗の全変更を rollback する', async () => {
    const reserveEntity = require('../../dist/db/entities/Reserve').default;
    const ReserveDB = require('../../dist/model/db/ReserveDB').default;
    const dataSource = new DataSource({
        type: 'better-sqlite3',
        database: ':memory:',
        entities: [reserveEntity],
        synchronize: true,
        logging: false,
    });
    await dataSource.initialize();
    const logger = {
        getLogger: () => ({ system: { info() {}, warn() {}, error() {}, debug() {} } }),
    };
    const db = new ReserveDB({ getConnection: async () => dataSource }, { run: action => action() }, logger);
    const reserve = (id, name) => ({
        id,
        updateTime: id,
        channelId: 1,
        channel: 'テスト局',
        channelType: 'GR',
        startAt: id * 1000,
        endAt: id * 1000 + 1800000,
        name,
        halfWidthName: name,
    });

    try {
        await dataSource.manager.insert(reserveEntity, reserve(1, '既存予約'));
        const queryRunner = dataSource.createQueryRunner();
        await queryRunner.startTransaction();
        try {
            await db.restore([reserve(2, '復元途中')], queryRunner);
            await assert.rejects(db.restore([reserve(3, '重複'), reserve(3, '重複')], queryRunner));
            await queryRunner.rollbackTransaction();
        } finally {
            await queryRunner.release();
        }

        const rows = await dataSource.manager.find(reserveEntity);
        assert.deepEqual(
            rows.map(item => [item.id, item.name]),
            [[1, '既存予約']],
        );
    } finally {
        await dataSource.destroy();
    }
});

test('録画タグの junction link を MySQL/SQLite 共通の metadata query 形式で退避・復元できる', async () => {
    const Recorded = require('../../dist/db/entities/Recorded').default;
    const RecordedTag = require('../../dist/db/entities/RecordedTag').default;
    const Thumbnail = require('../../dist/db/entities/Thumbnail').default;
    const VideoFile = require('../../dist/db/entities/VideoFile').default;
    const DropLogFile = require('../../dist/db/entities/DropLogFile').default;
    const dataSource = new DataSource({
        type: 'better-sqlite3',
        database: ':memory:',
        entities: [Recorded, RecordedTag, Thumbnail, VideoFile, DropLogFile],
        synchronize: true,
        logging: false,
    });
    await dataSource.initialize();
    try {
        const recordedMetadata = dataSource.getMetadata(Recorded);
        const relation = recordedMetadata.relations.find(item => item.propertyName === 'tags');
        assert.ok(relation?.junctionEntityMetadata);
        const [recordedColumn] = relation.junctionEntityMetadata.ownerColumns;
        const [tagColumn] = relation.junctionEntityMetadata.inverseColumns;

        await dataSource.manager.insert(RecordedTag, {
            id: 12,
            name: 'タグ',
            halfWidthName: 'ﾀｸﾞ',
            color: '#123456',
            parentId: null,
        });
        const recordedColumns = recordedMetadata.columns;
        const values = {
            id: 7,
            channelId: 101,
            channelName: '局',
            name: '番組',
            halfWidthName: 'ﾊﾞﾝｸﾞﾐ',
            startAt: 1000,
            endAt: 2000,
            duration: 1000,
            isRecording: false,
        };
        const names = [];
        const params = [];
        for (const column of recordedColumns) {
            if (Object.hasOwn(values, column.propertyName)) {
                names.push(dataSource.driver.escape(column.databaseName));
                params.push(values[column.propertyName]);
            } else if (!column.isNullable && column.default === undefined && !column.isGenerated) {
                names.push(dataSource.driver.escape(column.databaseName));
                params.push(/int|bigint|real|boolean|numeric/i.test(String(column.type)) ? 0 : '');
            }
        }
        const table = dataSource.driver.escape(recordedMetadata.tableName);
        await dataSource.query(
            `INSERT INTO ${table} (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`,
            params,
        );
        await dataSource.createQueryBuilder().relation(Recorded, 'tags').of(7).add(12);

        const savedLinks = await dataSource
            .createQueryBuilder()
            .select(`tagLink.${dataSource.driver.escape(recordedColumn.databaseName)}`, 'recordedId')
            .addSelect(`tagLink.${dataSource.driver.escape(tagColumn.databaseName)}`, 'recordedTagId')
            .from(relation.junctionEntityMetadata.tablePath, 'tagLink')
            .getRawMany();
        assert.deepEqual(savedLinks, [{ recordedId: 7, recordedTagId: 12 }]);

        const queryRunner = dataSource.createQueryRunner();
        await queryRunner.startTransaction();
        try {
            await queryRunner.manager
                .createQueryBuilder()
                .delete()
                .from(relation.junctionEntityMetadata.tablePath)
                .execute();
            await queryRunner.manager
                .createQueryBuilder()
                .insert()
                .into(relation.junctionEntityMetadata.tablePath)
                .values({
                    [recordedColumn.databaseName]: savedLinks[0].recordedId,
                    [tagColumn.databaseName]: savedLinks[0].recordedTagId,
                })
                .execute();
            await queryRunner.commitTransaction();
        } catch (error) {
            if (queryRunner.isTransactionActive) await queryRunner.rollbackTransaction();
            throw error;
        } finally {
            await queryRunner.release();
        }

        const restored = await dataSource.createQueryBuilder().relation(Recorded, 'tags').of(7).loadMany();
        assert.deepEqual(
            restored.map(item => item.id),
            [12],
        );
    } finally {
        await dataSource.destroy();
    }
});

test('SQLite backup reads remain on one snapshot while another connection commits', async t => {
    const fs = require('node:fs/promises');
    const os = require('node:os');
    const path = require('node:path');
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'epgs-backup-snapshot-'));
    const database = path.join(dir, 'snapshot.sqlite');
    const source = new DataSource({ type: 'better-sqlite3', database, entities: [Rule, Reserve], synchronize: true });
    const writer = new DataSource({ type: 'better-sqlite3', database, entities: [Rule, Reserve] });
    t.after(async () => {
        if (writer.isInitialized) await writer.destroy();
        if (source.isInitialized) await source.destroy();
        await fs.rm(dir, { recursive: true, force: true });
    });
    await source.initialize();
    await source.query('PRAGMA journal_mode = WAL');
    await writer.initialize();
    await source.manager.insert(Rule, { id: 1, value: 'old-rule' });
    await source.manager.insert(Reserve, { id: 1, value: 'old-reserve' });

    const { readBackupSnapshot } = require('../../dist/DBRestoreUtil');
    const snapshot = await readBackupSnapshot(source, async manager => {
        const first = await manager.findOneByOrFail(Rule, { id: 1 });
        await writer.transaction(async tx => {
            await tx.update(Rule, 1, { value: 'new-rule' });
            await tx.update(Reserve, 1, { value: 'new-reserve' });
        });
        const second = await manager.findOneByOrFail(Reserve, { id: 1 });
        return [first.value, second.value];
    });

    assert.deepEqual(snapshot, ['old-rule', 'old-reserve']);
    assert.equal((await source.manager.findOneByOrFail(Reserve, { id: 1 })).value, 'new-reserve');
});
