'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { inspectRecoveryEvidence } = require('../../dist/model/operator/storage/StorageRecoveryInspection');
const { identityOf } = require('../../dist/model/operator/storage/StorageRecoveryEvidence');

test('receipt observation distinguishes absence, changed content metadata and missing mount without mutating state', async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'epg-review-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const src = await fs.realpath(root);
    const dest = path.join(src, 'nas');
    await fs.mkdir(dest);
    for (const dir of [src,dest]) {
        await fs.writeFile(path.join(dir,'.mounted'),'marker');
        await fs.writeFile(path.join(dir,'test.ts'),Buffer.alloc(188,0x47));
    }
    const config = { recordedTmp:src, recording:{storageTmpMountMarker:'.mounted'}, recorded:[{name:'NAS',path:dest,mountMarker:'.mounted'}] };
    const evidence = { source:{name:'tmp',root:src,marker:'.mounted',relativePath:'test.ts',identity:identityOf(await fs.stat(path.join(src,'test.ts')))},
        destination:{name:'NAS',root:dest,marker:'.mounted',relativePath:'test.ts',identity:identityOf(await fs.stat(path.join(dest,'test.ts')))} };
    assert.deepEqual(await inspectRecoveryEvidence(config,evidence),{source:'matched',destination:'matched'});
    await fs.unlink(path.join(src,'test.ts'));
    await fs.appendFile(path.join(dest,'test.ts'),'x');
    assert.deepEqual(await inspectRecoveryEvidence(config,evidence),{source:'missing',destination:'changed'});
    await fs.unlink(path.join(src,'.mounted'));
    assert.deepEqual(await inspectRecoveryEvidence(config,evidence),{source:'unavailable',destination:'changed'});
    assert.equal((await fs.stat(path.join(dest,'test.ts'))).size,189);
});
