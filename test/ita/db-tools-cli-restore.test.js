'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const Database = require('better-sqlite3');

test('DBTools CLI rolls back real SQLite data on a late validation failure and exits', t => {
    const project = path.resolve(__dirname, '../..');
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'epgs-db-cli-'));
    t.after(() => fs.rmSync(work, { recursive: true, force: true }));
    fs.cpSync(path.join(project, 'dist'), path.join(work, 'dist'), { recursive: true });
    fs.copyFileSync(path.join(project, 'package.json'), path.join(work, 'package.json'));
    fs.mkdirSync(path.join(work, 'config'));
    fs.mkdirSync(path.join(work, 'data'));
    fs.writeFileSync(path.join(work, 'config', 'config.yml'), 'dbtype: sqlite\nport: 18888\n');
    const backupPath = path.join(work, 'backup.json');
    const databasePath = path.join(work, 'data', 'database.db');
    const invoke = mode => spawnSync(process.execPath, ['dist/DBTools.js', '-m', mode, '-o', backupPath], {
        cwd: work,
        env: { ...process.env, NODE_PATH: path.join(project, 'node_modules') },
        timeout: 10_000,
        encoding: 'utf8',
    });
    const success = mode => {
        const result = invoke(mode);
        assert.equal(result.status, 0, result.error?.message ?? result.stderr);
    };
    const edit = run => {
        const db = new Database(databasePath);
        try { return run(db); } finally { db.close(); }
    };
    const names = () => edit(db => db.prepare('SELECT name FROM recorded_tag ORDER BY id').pluck().all());

    fs.writeFileSync(backupPath, '{');
    const invalid = invoke('restore');
    assert.equal(invalid.status, 1, invalid.error?.message ?? invalid.stderr);
    assert.match(invalid.stderr, /unable to read or validate backup file/);
    assert.equal(fs.existsSync(databasePath), false);

    success('backup');
    edit(db => db.prepare('INSERT INTO recorded_tag (id, name, halfWidthName, color) VALUES (1, ?, ?, ?)').run('backup tag', 'backup tag', 'blue'));
    success('backup');
    const backup = fs.readFileSync(backupPath, 'utf8');
    edit(db => db.prepare("UPDATE recorded_tag SET name = 'current tag'").run());
    fs.writeFileSync(backupPath, JSON.stringify({ ...JSON.parse(backup), seriesItems: [{ id: 77 }] }));

    const failed = invoke('restore');
    assert.deepEqual(names(), ['current tag']);
    assert.equal(failed.status, 1, failed.error?.message ?? (failed.stderr || failed.stdout));
    assert.match(failed.stderr, /database restore failed/);

    fs.writeFileSync(backupPath, backup);
    success('restore');
    assert.deepEqual(names(), ['backup tag']);
    edit(db => db.prepare('INSERT INTO watch_history (videoFileId, recordedId, updatedAt) VALUES (7, 70, 1)').run());
    const legacy = JSON.parse(backup);
    delete legacy.watchHistoryItems;
    fs.writeFileSync(backupPath, JSON.stringify(legacy));
    const refused = invoke('restore');
    assert.equal(refused.status, 1, refused.error?.message ?? refused.stderr);
    assert.match(refused.stderr, /watch_history=1/);
    assert.deepEqual(names(), ['backup tag']);
    assert.equal(edit(db => db.prepare('SELECT COUNT(*) FROM watch_history').pluck().get()), 1);
    success('backup');
    const withHistory = JSON.parse(fs.readFileSync(backupPath, 'utf8'));
    assert.equal(withHistory.watchHistoryItems.length, 1);
    edit(db => db.prepare('UPDATE watch_history SET updatedAt = 2').run());
    success('restore');
    assert.equal(edit(db => db.prepare('SELECT updatedAt FROM watch_history').pluck().get()), 1);
    edit(db => db.prepare('INSERT INTO watch_history (videoFileId, recordedId, userId, updatedAt) VALUES (8, 80, 42, 3)').run());
    success('backup');
    assert.equal(JSON.parse(fs.readFileSync(backupPath, 'utf8')).watchHistoryItems.length, 1);
    const userHistoryRefused = invoke('restore');
    assert.equal(userHistoryRefused.status, 1, userHistoryRefused.error?.message ?? userHistoryRefused.stderr);
    assert.match(userHistoryRefused.stderr, /watch_history with userId=1/);
    assert.equal(edit(db => db.prepare('SELECT COUNT(*) FROM watch_history').pluck().get()), 2);
    edit(db => {
        db.prepare('DELETE FROM watch_history WHERE userId IS NOT NULL').run();
        db.prepare('INSERT INTO program_series_link (programId, seriesId, manualLock, updatedAt) VALUES (8, 80, 1, 3)').run();
    });
    const programLinkRefused = invoke('restore');
    assert.equal(programLinkRefused.status, 1, programLinkRefused.error?.message ?? programLinkRefused.stderr);
    assert.match(programLinkRefused.stderr, /program_series_link=1/);
    assert.equal(edit(db => db.prepare('SELECT COUNT(*) FROM program_series_link').pluck().get()), 1);
    edit(db => {
        db.prepare('DELETE FROM program_series_link').run();
        db.prepare("INSERT INTO series (id, title, normalizedTitle, createdAt, updatedAt) VALUES (80, 'series', 'series', 1, 1)").run();
    });
    delete withHistory.seriesItems;
    fs.writeFileSync(backupPath, JSON.stringify(withHistory));
    const legacySeriesRefused = invoke('restore');
    assert.equal(legacySeriesRefused.status, 1, legacySeriesRefused.error?.message ?? legacySeriesRefused.stderr);
    assert.match(legacySeriesRefused.stderr, /series=1/);
    assert.equal(edit(db => db.prepare('SELECT COUNT(*) FROM series').pluck().get()), 1);
    assert.deepEqual(edit(db => db.pragma('integrity_check')), [{ integrity_check: 'ok' }]);
    assert.deepEqual(edit(db => db.pragma('foreign_key_check')), []);
});
