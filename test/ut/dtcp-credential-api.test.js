'use strict';
require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const Model = require('../../dist/model/api/dtcp/DtcpCredentialApiModel').default;
const actor = { userId: 1, name: 'admin', authEnabled: true };
const crypto = { isEncrypted: s => s.startsWith('enc:'), encrypt: s => 'enc:' + s, decrypt: s => s.slice(4) };
const db = { findAll: async () => [], findById: async () => null, findActive: async () => null };
const audit = { record: () => {} };
test('一覧は空でも秘密情報を含まない', async () => {
    const model = new Model(db, crypto, audit, {});
    assert.deepEqual(await model.list(), { items: [] });
});
test('認証無効時の reveal は拒否される', async () => {
    const model = new Model(db, crypto, audit, {});
    await assert.rejects(model.reveal(1, 'password', { ...actor, authEnabled: false }), /Forbidden/);
});

test('reveal のパスワード不一致は 401 相当の固定コードになる', async () => {
    const model = new Model(db, crypto, audit, { login: async () => { throw new Error('bad secret'); } });
    await assert.rejects(model.reveal(1, 'password', actor), { message: 'InvalidCredentials' });
});
test('保存済み認証情報の一覧に暗号文も平文も現れない', async () => {
    const row = { id: 2, name: 'test', certificateEnc: 'enc:certificate', privateKeyEnc: 'enc:private',
        certificateFingerprint: '0123456789abcdef', deviceId: '0102030405', isActive: true, createdAt: 1, updatedAt: 1 };
    const model = new Model({ ...db, findAll: async () => [row] }, crypto, audit, {});
    const result = JSON.stringify(await model.list());
    assert.doesNotMatch(result, /enc:|privateKeyEnc|certificateEnc/);
});
test('reveal は再認証した本人だけに復号値を返し監査に値を含めない', async () => {
    const row = { id: 2, name: 'test', certificateEnc: 'enc:certificate', privateKeyEnc: 'enc:private',
        certificateFingerprint: '0123456789abcdef', deviceId: '0102030405', isActive: true, createdAt: 1, updatedAt: 1 };
    const events = [];
    const model = new Model({ ...db, findById: async () => row }, crypto, { record: e => events.push(e) },
        { login: async () => ({ user: { id: 1 } }) });
    const result = await model.reveal(2, 'password', actor);
    assert.equal(result.certificate, 'certificate');
    assert.equal(result.privateKey, 'private');
    assert.doesNotMatch(JSON.stringify(events), /password|certificateEnc|privateKey|enc:/);
});
test('バックアップは暗号文を維持し平文を返さない', async () => {
    const row = { id: 2, name: 'test', certificateEnc: 'enc:abc', privateKeyEnc: 'enc:def',
        certificateFingerprint: '0123456789abcdef', deviceId: '0102030405', isActive: true };
    const model = new Model({ ...db, findAll: async () => [row] }, crypto, audit, {});
    const backup = await model.backup(actor);
    assert.equal(backup.profiles[0].certificateEnc, 'enc:abc');
    assert.equal(backup.profiles[0].privateKeyEnc, 'enc:def');
    assert.equal('certificate' in backup.profiles[0], false);
});

test('暗号化バックアップを復元し、再取込時は同じ指紋を skipped にする', async () => {
    const fs = require('node:fs');
    const os = require('node:os');
    const path = require('node:path');
    const validator = require('../../dist/model/dlna/credentials/DtcpCredentialValidator');
    // Python ecdsa で生成した試験用 CA と機器鍵。実在の認証情報ではない。
    const authority = Buffer.from('5ecaf965f3231ab40ca64cceaccb3feda8acb9fd2a2203ce831293c032e77c59dabc5e8c233274e1', 'hex');
    const certificate = '010000010203040543b601b012703341355c78c0110757af68ec15e35a0180b057ed8612392ec711f14f1b62e6751c9c01fa9d08673439acf0223b6561543bb1002a051b018da15d94eed1aa47710439166e34cce72118b2';
    const privateKey = '0000000000000000000000000000000000000007';
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'dtcp-credential-test-'));
    const previousKeyPath = process.env.EPGSTATION_SECRET_KEY_FILE;
    process.env.EPGSTATION_SECRET_KEY_FILE = path.join(temp, 'secret.key');
    const SecretCrypto = require('../../dist/model/security/SecretCrypto').default;
    const realCrypto = new SecretCrypto({ getConfig: () => ({}) });
    const store = () => {
        const rows = [];
        return {
            rows,
            findAll: async () => rows.map(row => ({ ...row })),
            findById: async id => rows.find(row => row.id === id) ?? null,
            save: async row => { row.id = rows.length + 1; rows.push({ ...row }); return row.id; },
        };
    };
    validator.DTCP_DEFAULT_AUTHORITY_PUBLIC_KEYS.push(authority);
    try {
        const sourceDB = store();
        const source = new Model(sourceDB, realCrypto, audit, {});
        await source.create({ name: '試験用', certificate, privateKey }, actor);
        sourceDB.rows[0].isActive = true;
        const backup = await source.backup(actor);
        assert.equal(backup.profiles.length, 1);
        assert.notEqual(backup.profiles[0].certificateEnc, certificate);
        assert.notEqual(backup.profiles[0].privateKeyEnc, privateKey);
        const targetDB = store();
        const target = new Model(targetDB, realCrypto, audit, {});
        assert.deepEqual(await target.restore(backup, actor), { restored: 1, skipped: 0, activated: true });
        assert.deepEqual(await target.restore(backup, actor), { restored: 0, skipped: 1, activated: false });
        assert.equal(targetDB.rows.length, 1);
        assert.equal(targetDB.rows[0].certificateEnc, backup.profiles[0].certificateEnc);
        assert.equal(targetDB.rows[0].privateKeyEnc, backup.profiles[0].privateKeyEnc);
        assert.equal(realCrypto.decrypt(targetDB.rows[0].certificateEnc), certificate);
        assert.equal(realCrypto.decrypt(targetDB.rows[0].privateKeyEnc), privateKey);
        assert.equal(targetDB.rows[0].isActive, true);
    } finally {
        validator.DTCP_DEFAULT_AUTHORITY_PUBLIC_KEYS.pop();
        if (previousKeyPath === undefined) delete process.env.EPGSTATION_SECRET_KEY_FILE;
        else process.env.EPGSTATION_SECRET_KEY_FILE = previousKeyPath;
        fs.rmSync(temp, { recursive: true, force: true });
    }
});
