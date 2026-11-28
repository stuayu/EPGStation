'use strict';
require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const { DataSource } = require('typeorm');
const { AddDtcpCredentialProfile1794100000000 } = require('../../dist/db/migrations/sqlite/1794100000000-AddDtcpCredentialProfile');
test('SQLite マイグレーションは up/down/up と同時有効化の一意性を保証する', async () => {
    const db = new DataSource({ type: 'better-sqlite3', database: ':memory:' });
    await db.initialize();
    const query = db.createQueryRunner();
    const migration = new AddDtcpCredentialProfile1794100000000();
    try {
        await migration.up(query);
        await query.query(`INSERT INTO dtcp_credential_profile (name, certificateEnc, privateKeyEnc, certificateFingerprint, deviceId, isActive, createdAt, updatedAt) VALUES ('a','enc:a','enc:b','a','a',1,0,0)`);
        await assert.rejects(query.query(`INSERT INTO dtcp_credential_profile (name, certificateEnc, privateKeyEnc, certificateFingerprint, deviceId, isActive, createdAt, updatedAt) VALUES ('b','enc:a','enc:b','b','b',1,0,0)`));
        await migration.down(query);
        await migration.up(query);
        const rows = await query.query(`SELECT count(*) AS count FROM dtcp_credential_profile`);
        assert.equal(rows[0].count, 0);
    } finally { await query.release(); await db.destroy(); }
});
