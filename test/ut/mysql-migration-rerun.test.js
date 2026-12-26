'use strict';
// MySQL/MariaDB は DDL をトランザクションで戻せない。途中で失敗した migration を
// 再実行できること、TRIGGER が作れない環境でも起動を止めないことを確認する。
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');

const dir = path.resolve(__dirname, '../../dist/db/migrations/mysql');
const migrations = fs
    .readdirSync(dir)
    .filter(f => /^17976\d{8}-.*\.js$/.test(f))
    .sort()
    .map(f => ({ file: f, Migration: Object.values(require(path.join(dir, f)))[0] }));
const byStamp = stamp => migrations.find(m => m.file.startsWith(stamp)).Migration;

/** 状態を持つ偽の MySQL。failAt 番目の変更で止まる。 */
const fakeMysql = ({ failAt = Infinity, triggerErrno } = {}) => {
    const state = { tables: new Map(), triggers: new Set(), control: false };
    let changes = 0;
    const change = () => {
        if (++changes === failAt) throw Error('interrupted');
    };
    const table = name => {
        if (!state.tables.has(name)) throw Error(`no table ${name}`);
        return state.tables.get(name);
    };
    const addUnique = (set, value) => {
        if (set.has(value)) throw Error(`duplicate ${value}`);
        set.add(value);
    };
    const q = {
        state,
        heal: () => (failAt = Infinity),
        async query(sql, args = []) {
            const text = sql.replace(/`/g, '').replace(/\s+/g, ' ').trim();
            let m;
            if (/information_schema\.triggers/i.test(text)) return state.triggers.has(args[0]) ? [{ 1: 1 }] : [];
            if ((m = /^CREATE TRIGGER (\w+)/i.exec(text))) {
                if (triggerErrno !== undefined) throw Object.assign(Error('denied'), { errno: triggerErrno });
                change();
                return addUnique(state.triggers, m[1]);
            }
            if (/^SELECT id FROM download_share_control/i.test(text)) return state.control ? [{ id: 1 }] : [];
            if ((m = /^CREATE TABLE (IF NOT EXISTS )?(\w+)/i.exec(text))) {
                if (state.tables.has(m[2])) {
                    if (m[1]) return;
                    throw Error(`duplicate table ${m[2]}`);
                }
                change();
                return void state.tables.set(m[2], { columns: new Set(), indices: new Set() });
            }
            if ((m = /^ALTER TABLE (\w+) ADD (?:COLUMN )?(\w+)/i.exec(text))) {
                change();
                return addUnique(table(m[1]).columns, m[2]);
            }
            throw Error(`unexpected ${text}`);
        },
        async createTable(t, ifNotExist) {
            if (state.tables.has(t.name)) {
                if (ifNotExist) return;
                throw Error(`duplicate table ${t.name}`);
            }
            change();
            state.tables.set(t.name, { columns: new Set(t.columns.map(c => c.name)), indices: new Set() });
        },
        async createIndex(name, index) {
            change();
            addUnique(table(name).indices, index.name);
        },
        async getTable(name) {
            const t = state.tables.get(name);
            return t && { indices: [...t.indices].map(i => ({ name: i })), findColumnByName: () => undefined };
        },
        async hasColumn(name, column) {
            return table(name).columns.has(column);
        },
        manager: {
            createQueryBuilder: () => {
                const b = {
                    insert: () => b,
                    into: () => b,
                    values: () => b,
                    async execute() {
                        if (state.control) throw Error('duplicate control row');
                        change();
                        state.control = true;
                    },
                };
                return b;
            },
        },
    };
    return q;
};

for (const stamp of ['1797600020000', '1797600070000', '1797600080000', '1797600090000', '1797600130000']) {
    test(`${stamp} はどの段階で失敗しても再実行で完了する`, async () => {
        for (let failAt = 1; failAt < 12; failAt++) {
            const q = fakeMysql({ failAt });
            if (stamp === '1797600020000')
                q.state.tables.set('storage_recovery_receipt', { columns: new Set(), indices: new Set() });
            const migration = new (byStamp(stamp))();
            try {
                await migration.up(q);
                break;
            } catch (err) {
                assert.equal(err.message, 'interrupted');
            }
            q.heal();
            await assert.doesNotReject(migration.up(q), `failAt=${failAt}`);
        }
    });
}

for (const errno of [1142, 1227, 1419]) {
    test(`TRIGGER を作れない環境 (errno ${errno}) でも migration は完了する`, async () => {
        for (const stamp of ['1797600090000', '1797600130000']) {
            const q = fakeMysql({ triggerErrno: errno });
            await assert.doesNotReject(new (byStamp(stamp))().up(q));
            assert.equal(q.state.triggers.size, 0);
        }
    });
}

test('TRIGGER 以外の理由の失敗は握り潰さない', async () => {
    const q = fakeMysql({ triggerErrno: 1064 });
    await assert.rejects(new (byStamp('1797600090000'))().up(q), /denied/);
});

test('共有の発行は監査トリガーを用意できなければ行わない', async () => {
    const DownloadShareDB = require('../../dist/model/db/DownloadShareDB').default;
    let inserted = 0;
    const q = fakeMysql({ triggerErrno: 1142 });
    const connection = {
        options: { type: 'mysql' },
        query: (...args) => q.query(...args),
        getRepository: () => ({ insert: async () => inserted++ }),
    };
    const db = new DownloadShareDB({ getConnection: async () => connection });
    await assert.rejects(db.create({}), /denied/);
    assert.equal(inserted, 0);

    const ok = fakeMysql();
    connection.query = (...args) => ok.query(...args);
    await db.create({});
    assert.equal(inserted, 1);
    assert.equal(ok.state.triggers.size, 3);
});

test('トリガーが無くても、未処理の自動エンコード依頼があれば復元を確定しない', async () => {
    const RecordedDB = require('../../dist/model/db/RecordedDB').default;
    let inserted = 0;
    const builder = { delete: () => builder, from: () => builder, execute: async () => {} };
    const runner = {
        manager: {
            createQueryBuilder: () => builder,
            insert: async () => inserted++,
            count: async () => 1,
        },
    };
    const db = new RecordedDB({}, {}, {}, {}, { getLogger: () => ({ system: { error() {} } }) });
    await assert.rejects(db.restore([{ id: 1 }], runner), /restore error/);
    assert.equal(inserted, 0);
});
