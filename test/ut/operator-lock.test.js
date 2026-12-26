'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { OperatorLock } = require('../../dist/model/operator/storage/OperatorLock');
const classPath = require.resolve('../../dist/model/operator/storage/OperatorLock');

function fixture(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epg-operator-lock-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    return path.join(dir, 'operator-lock.db');
}
function startHolder(t, file, program) {
    const code = program ?? `
        const { acquireOperatorLock } = require(process.argv[1]);
        acquireOperatorLock(process.argv[2]);
        process.send('acquired');
        setInterval(() => {}, 1000);
    `;
    const child = spawn(process.execPath, ['-e', code, classPath, file], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
    t.after(async () => {
        if (child.exitCode === null && child.signalCode === null) {
            const exited = once(child, 'exit');
            child.kill('SIGKILL');
            await exited;
        }
    });
    return child;
}
test('cooperating Operator processes sharing one data directory cannot overlap; OS releases lock on crash',
    { timeout: 10000 }, async t => {
        const file = fixture(t);
        const first = startHolder(t, file);
        const granted = Promise.race([once(first, 'message'), once(first, 'exit').then(() => {
            throw new Error('holder exited before acquiring lock');
        })]);
        assert.equal((await granted)[0], 'acquired');
        const second = spawn(process.execPath, ['-e',
            "new (require(process.argv[1]).OperatorLock)(process.argv[2]);", classPath, file],
        { stdio: ['ignore', 'ignore', 'pipe'] });
        let stderr = '';
        second.stderr.on('data', d => { stderr += d; });
        const [exitCode] = await once(second, 'close');
        assert.notEqual(exitCode, 0);
        assert.match(stderr, /SQLITE_BUSY|database is locked/);
        const exited = once(first, 'exit');
        first.kill('SIGKILL');
        await exited;
        const next = new OperatorLock(file);
        next.close();
    });
test('normal close permits another acquisition and does not unlink the lock file', t => {
    const file = fixture(t);
    const first = new OperatorLock(file);
    const identity = fs.statSync(file);
    first.close();
    first.close();
    const second = new OperatorLock(file);
    assert.equal(fs.statSync(file).ino, identity.ino);
    second.close();
});
test('corruption, nonregular file or hardlinked lock is not accepted', t => {
    const file = fixture(t);
    fs.writeFileSync(file, 'not sqlite');
    assert.throws(() => new OperatorLock(file));
    fs.unlinkSync(file);
    fs.mkdirSync(file);
    assert.throws(() => new OperatorLock(file), /OperatorLockNotRegular/);
    fs.rmdirSync(file);
    fs.writeFileSync(file, '', { mode: 0o600 });
    fs.linkSync(file, file + '.alias');
    assert.throws(() => new OperatorLock(file), /OperatorLockNotRegular/);
});

test('POSIX lock rejects files accessible to other users', { skip: process.platform === 'win32' }, t => {
    const file = fixture(t);
    fs.writeFileSync(file, '', { mode: 0o600 });
    fs.chmodSync(file, 0o666);
    assert.throws(() => new OperatorLock(file), /OperatorLockNotPrivate/);
});

test('Operator crash releases startup lock but does not discard the durable recording reference',
    { timeout: 10000 }, async t => {
        const file = fixture(t);
        const journalPath = path.join(path.dirname(file), 'recording-reference-journal.db');
        const journalClassPath = require.resolve('../../dist/model/operator/storage/RecordingReferenceJournal');
        const code = [
            'const { acquireOperatorLock } = require(process.argv[1]);',
            'acquireOperatorLock(process.argv[2]);',
            'const { RecordingReferenceJournal } = require(' + JSON.stringify(journalClassPath) + ');',
            'const journal = new RecordingReferenceJournal(' + JSON.stringify(journalPath) + ');',
            "journal.grant('owner', 'token', 42);",
            "process.send('acquired');",
            'setInterval(() => {}, 1000);',
        ].join('\n');
        const child = startHolder(t, file, code);
        const granted = Promise.race([once(child, 'message'), once(child, 'exit').then(() => {
            throw new Error('holder exited before durable grant');
        })]);
        assert.equal((await granted)[0], 'acquired');
        const exited = once(child, 'exit');
        child.kill('SIGKILL');
        await exited;
        const lock = new OperatorLock(file);
        try {
            const { RecordingReferenceJournal } = require(journalClassPath);
            const journal = new RecordingReferenceJournal(journalPath);
            try { assert.deepEqual(journal.load(), [42]); }
            finally { journal.close(); }
        } finally { lock.close(); }
    });

test('別の Operator がロックを保持している場合は、少し待ってから起動を止める', { timeout: 10000 }, async t => {
    const { acquireOperatorLockOrContinue } = require(classPath);
    const file = fixture(t);
    const holder = startHolder(t, file);
    await once(holder, 'message');
    await assert.rejects(acquireOperatorLockOrContinue(file, () => assert.fail('must not continue'), 600), /locked|busy/i);
});
