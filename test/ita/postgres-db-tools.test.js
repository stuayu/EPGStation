'use strict';
// EPGSTATION_TEST_PG を指定したときだけ実行する (一時データベースを作って使い、終わったら消す)
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const url = process.env.EPGSTATION_TEST_PG;

test(
    'PostgreSQL: DBTools でバックアップと復元ができる',
    { skip: url === undefined ? 'EPGSTATION_TEST_PG が未設定' : false },
    async t => {
        const { Client } = require('pg');
        const project = path.resolve(__dirname, '../..');
        const work = fs.mkdtempSync(path.join(os.tmpdir(), 'epgs-pg-cli-'));
        const base = new URL(url);
        const database = `epgs_test_cli_${process.pid}`;
        const admin = new Client({ connectionString: url });
        await admin.connect();
        await admin.query(`CREATE DATABASE ${database}`);
        const connection = new URL(url);
        connection.pathname = `/${database}`;
        const client = new Client({ connectionString: connection.href });
        t.after(async () => {
            await client.end().catch(() => {});
            await admin.query(`DROP DATABASE ${database} WITH (FORCE)`);
            await admin.end();
            fs.rmSync(work, { recursive: true, force: true });
        });

        fs.cpSync(path.join(project, 'dist'), path.join(work, 'dist'), { recursive: true });
        fs.copyFileSync(path.join(project, 'package.json'), path.join(work, 'package.json'));
        fs.mkdirSync(path.join(work, 'config'));
        fs.mkdirSync(path.join(work, 'data'));
        // JSON は YAML としても読める
        fs.writeFileSync(
            path.join(work, 'config', 'config.yml'),
            JSON.stringify({
                port: 18888,
                dbtype: 'postgres',
                postgres: {
                    host: base.hostname,
                    port: Number(base.port || 5432),
                    user: decodeURIComponent(base.username),
                    password: decodeURIComponent(base.password),
                    database,
                },
            }),
        );
        const backupPath = path.join(work, 'backup.json');
        const run = mode => {
            const result = spawnSync(process.execPath, ['dist/DBTools.js', '-m', mode, '-o', backupPath], {
                cwd: work,
                env: { ...process.env, NODE_PATH: path.join(project, 'node_modules') },
                timeout: 30_000,
                encoding: 'utf8',
            });
            assert.equal(result.status, 0, result.error?.message ?? (result.stderr || result.stdout));
        };
        const tags = async () =>
            (await client.query('SELECT id, name FROM recorded_tag ORDER BY id')).rows.map(r => [r.id, r.name]);

        run('backup'); // 空のデータベースは初回の接続で作られる
        await client.connect();
        await client.query(
            "INSERT INTO recorded_tag (id, name, halfwidthname, color) VALUES (5, 'backup tag', 'backup tag', 'blue')",
        );
        // 録画とタグの結び付き。NOT NULL で既定値の無い列は型ごとの空値で埋める
        const required = await client.query(
            `SELECT column_name, data_type FROM information_schema.columns
             WHERE table_name = 'recorded' AND is_nullable = 'NO' AND column_default IS NULL
               AND is_identity = 'NO' AND column_name <> 'id'`,
        );
        const empty = type => (type === 'boolean' ? false : /char|text/.test(type) ? '' : 0);
        await client.query(
            `INSERT INTO recorded (id, ${required.rows.map(r => r.column_name).join(', ')})
             VALUES (7, ${required.rows.map((r, i) => `$${i + 1}`).join(', ')})`,
            required.rows.map(r => empty(r.data_type)),
        );
        await client.query('INSERT INTO recorded_tags_recorded_tag (recordedid, recordedtagid) VALUES (7, 5)');
        const links = async () =>
            (await client.query('SELECT recordedid, recordedtagid FROM recorded_tags_recorded_tag')).rows;
        run('backup');
        await client.query("UPDATE recorded_tag SET name = 'current tag'");
        run('restore');

        assert.deepEqual(await tags(), [[5, 'backup tag']]);
        assert.deepEqual(await links(), [{ recordedid: 7, recordedtagid: 5 }]);
        const next = await client.query(
            "INSERT INTO recorded_tag (name, halfwidthname, color) VALUES ('new', 'new', 'red') RETURNING id",
        );
        assert.ok(next.rows[0].id > 5, '復元後の自動採番が衝突しない');
    },
);
