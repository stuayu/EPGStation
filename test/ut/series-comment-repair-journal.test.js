'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const SeriesCommentRepairJournal = require('../../dist/model/series/SeriesCommentRepairJournal').default;

const logger = { getLogger: () => ({ system: { error: () => {}, info: () => {}, warn: () => {} } }) };

const withJournalDir = async fn => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epgstation-comment-repair-journal-'));
    const previous = process.env.EPGSTATION_COMMENT_REPAIR_JOURNAL_DIR;
    process.env.EPGSTATION_COMMENT_REPAIR_JOURNAL_DIR = path.join(dir, 'journal');
    try {
        await fn(path.join(dir, 'journal'));
    } finally {
        if (previous === undefined) delete process.env.EPGSTATION_COMMENT_REPAIR_JOURNAL_DIR;
        else process.env.EPGSTATION_COMMENT_REPAIR_JOURNAL_DIR = previous;
        fs.rmSync(dir, { recursive: true, force: true });
    }
};

test('journal: 追記した順にそのまま読み出せる (複数回の追記を含む)', async () => {
    await withJournalDir(async () => {
        const journal = new SeriesCommentRepairJournal(logger);
        const first = [
            { kind: 'link', recordedId: 1, before: null, after: 5 },
            { kind: 'episode', episodeId: 10, before: { comment: '定刻放送', commentSource: 'dictionary' } },
        ];
        const second = [{ kind: 'broadcast', action: 'created', id: 5, afterUpdatedAt: 100 }];
        await journal.append('run-a', first);
        await journal.append('run-a', []);
        await journal.append('run-a', second);

        assert.deepEqual(await journal.readAll('run-a'), [...first, ...second]);
    });
});

test('journal: 記録が無い実行は空配列、remove で消え、消えた後の remove は何もしない', async () => {
    await withJournalDir(async () => {
        const journal = new SeriesCommentRepairJournal(logger);
        assert.deepEqual(await journal.readAll('run-none'), []);

        await journal.append('run-b', [{ kind: 'link', recordedId: 2, before: null, after: 6 }]);
        await journal.remove('run-b');
        assert.deepEqual(await journal.readAll('run-b'), []);
        await journal.remove('run-b');
    });
});

test('journal: 実行 ID に使えない文字があれば拒否する (パス区切りなどでファイルの外へ出さない)', async () => {
    await withJournalDir(async () => {
        const journal = new SeriesCommentRepairJournal(logger);
        await assert.rejects(journal.readAll('../evil'), /InvalidCommentRepairRunId/u);
        await assert.rejects(
            journal.append('a/b', [{ kind: 'link', recordedId: 1, before: null, after: 2 }]),
            /InvalidCommentRepairRunId/u,
        );
    });
});

test('journal: 壊れた行があれば読み込みを失敗させる (一部だけ巻き戻して状態を崩さない)', async () => {
    await withJournalDir(async dir => {
        const journal = new SeriesCommentRepairJournal(logger);
        await journal.append('run-c', [{ kind: 'link', recordedId: 1, before: null, after: 2 }]);
        fs.appendFileSync(path.join(dir, 'run-c.jsonl'), '{broken\n', 'utf8');

        await assert.rejects(journal.readAll('run-c'), /CommentRepairJournalIsBroken/u);
    });
});
