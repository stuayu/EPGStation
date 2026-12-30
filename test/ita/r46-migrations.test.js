'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { DataSource } = require('typeorm');

const root = path.resolve(__dirname, '../../dist/db/migrations');
const FIRST = 1797600000000;
// r46 の範囲の上限 (これより後の migration は後続の変更で、この検査の対象外)
const LAST = 1798600000000;
const COUNT = 17;
const DIALECTS = ['mysql', 'sqlite'];
// PostgreSQL はここまでを初期スキーマ 1 本にまとめている。これより後の変更は 3 種の DB に追加する
const POSTGRES_BASELINE = 1797600150000;

const load = dialect =>
    fs
        .readdirSync(path.join(root, dialect))
        .filter(file => /^\d{13}-.*\.js$/.test(file))
        .sort()
        .map(file => {
            const [timestamp, name] = file.slice(0, -3).split('-');
            const exported = Object.values(require(path.join(root, dialect, file)));
            assert.equal(exported.length, 1, file);
            return { timestamp: Number(timestamp), className: name + timestamp, Migration: exported[0] };
        });

test('PostgreSQL の初期スキーマより後の migration は 3 種の DB で同じ名前を持つ', () => {
    const later = dialect =>
        load(dialect)
            .filter(item => item.timestamp > POSTGRES_BASELINE)
            .map(item => item.Migration.name.replace(/\d{13}$/, ''));
    const postgres = load('postgres');
    assert.equal(postgres[0].timestamp, POSTGRES_BASELINE);
    assert.equal(new postgres[0].Migration().name, postgres[0].className);
    assert.deepEqual(later('postgres'), later('mysql'));
    assert.deepEqual(later('postgres'), later('sqlite'));
});

test('r46 の migration は MySQL と SQLite で同じ名前を持ち、旧番号が残っていない', () => {
    const names = DIALECTS.map(dialect => {
        const added = load(dialect).filter(item => item.timestamp >= FIRST && item.timestamp <= LAST);
        for (const item of added) {
            assert.equal(item.Migration.name, item.className, dialect);
            const declared = new item.Migration().name;
            if (declared !== undefined) assert.equal(declared, item.className, dialect);
        }
        assert.equal(
            load(dialect).some(item => /^(1795[0-6]0{8}|17975000[0-6]0{4})$/.test(String(item.timestamp))),
            false,
            dialect,
        );
        return added.map(item => item.className);
    });
    assert.equal(names[0].length, COUNT);
    assert.deepEqual(names[1], names[0]);
});

test('SQLite は全 migration を適用した後、追加分を戻して再適用できる', async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epgs-r46-migrations-'));
    const migrations = load('sqlite');
    const source = new DataSource({
        type: 'better-sqlite3',
        database: path.join(dir, 'database.db'),
        migrations: migrations.map(item => item.Migration),
    });
    await source.initialize();
    t.after(async () => {
        await source.destroy();
        fs.rmSync(dir, { recursive: true, force: true });
    });
    const schema = async () =>
        source.query(
            "SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name <> 'migrations' ORDER BY type, name",
        );

    assert.equal((await source.runMigrations()).length, migrations.length);
    const latest = await schema();
    // r46 より後に追加した migration の分も含めて、FIRST 以降をすべて戻す
    const added = migrations.filter(item => item.timestamp >= FIRST).length;
    for (let i = 0; i < added; i++) await source.undoLastMigration();
    const tables = (await schema()).filter(item => item.type === 'table').map(item => item.name);
    for (const table of ['download_share', 'download_share_audit', 'auto_encode_outbox', 'storage_recovery_receipt']) {
        assert.equal(tables.includes(table), false, table);
    }
    assert.equal((await source.runMigrations()).length, added);
    assert.deepEqual(
        (await schema()).map(item => item.name),
        latest.map(item => item.name),
    );
});
