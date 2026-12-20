'use strict';
require('reflect-metadata');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const DlnaLibrary = require('../../dist/model/dlna/server/DlnaLibrary').default;
const { resolveContainedFile } = require('../../dist/model/dlna/server/DlnaLibrary');

test('ルート内の通常ファイルだけを安全に解決し、境界越え・ディレクトリ・シンボリックリンクを拒否する', async () => {
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'dms-boundary-'));
    try {
        const root = path.join(workspace, 'recorded');
        const outside = path.join(workspace, 'outside.ts');
        await fs.mkdir(root);
        await fs.writeFile(outside, 'synthetic outside');
        await fs.writeFile(path.join(root, 'inside.ts'), 'synthetic inside');
        await fs.symlink(outside, path.join(root, 'link.ts'));
        assert.equal(await resolveContainedFile(root, 'inside.ts'), await fs.realpath(path.join(root, 'inside.ts')));
        for (const bad of [outside, '../outside.ts', 'link.ts', '.', 'missing.ts', 'C:\\fake.ts', 'inside.ts:stream']) {
            assert.equal(await resolveContainedFile(root, bad), null, bad);
        }
        const base = { videoFileId: 1, name: 'test', parentDirectoryName: 'recorded', size: 2, durationMs: 1, startAt: 1, thumbnailId: null };
        let file = { ...base, filePath: 'inside.ts' };
        let thumb = { filePath: 'inside.ts', format: 'jpeg' };
        const library = new DlnaLibrary(
            { findDlnaVideoFile: async () => file, findDlnaThumbnail: async () => thumb },
            { getParentDirPath: () => root },
            { getConfig: () => ({ recorded: [{ name: 'recorded' }], thumbnail: root }) },
        );
        assert.ok(await library.findItem(1));
        file = { ...base, parentDirectoryName: 'imported', filePath: 'inside.ts' };
        assert.equal(await library.findItem(1), null);
        file = { ...base, parentDirectoryName: 'tmp', filePath: 'inside.ts' };
        assert.equal(await library.findItem(1), null);
        file = { ...base, filePath: 'link.ts' };
        assert.equal(await library.findItem(1), null);
        thumb = { ...thumb, filePath: '../outside.ts' };
        assert.equal(await library.findThumbnail(1), null);
    } finally {
        await fs.rm(workspace, { recursive: true, force: true });
    }
});
