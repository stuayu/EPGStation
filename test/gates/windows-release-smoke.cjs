'use strict';
// Run in a fresh Windows staging checkout AFTER building dist there. Never start the recorder/service.
// Each selected suite owns only synthetic recordings, a loopback listener and temporary SQLite databases.
const {spawnSync} = require('node:child_process');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const root = path.resolve(__dirname, '../..');
const files = ['test/ut/hls-memory-store-llhls.test.js', 'test/ut/recording-file-reference.test.js',
    'test/ut/windows-service.test.js','test/ut/operator-lock.test.js','test/ut/operator-shutdown.test.js',
    'test/ut/recording-reference-journal.test.js','test/ita/windows-release-boundaries.test.js',
    'test/ita/release-staging-artifacts.test.js','test/ut/connection-check-docs-hint.test.js','test/ita/encode-startup-fence.test.js','test/ita/encode-ledger-restart.test.js','test/ita/auto-encode-outbox.test.js','test/ita/owned-worker-lifecycle.test.js', 'test/ita/download-share-file.test.js', 'test/itb/download-share-http.test.js',
    'test/itb/recorder-service-stream.test.js','test/itb/recorder-reconnect-baseline.test.js','test/itb/recorder-shutdown.test.js'];
function main(args) {
    if (args.includes('--plan') && args.length === 1) { console.log(files.join('\n')); return 0; }
    if (args.length || process.platform !== 'win32') { console.error('Requires native Windows staging; use --plan for the list only.'); return 2; }
    for (const file of ['config/config.yml', 'config/config.yaml', 'config/config.json']) {
        if (fs.existsSync(path.join(root, file))) { console.error('Refusing a configured checkout.'); return 2; }
    }
    if (!fs.existsSync(path.join(root, 'dist/model/downloadShare/DownloadShareFile.js'))) {
        console.error('Build matching Windows dependencies and dist in this disposable checkout first.'); return 2;
    }
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'epg-win-smoke-'));
    try {
        const child = spawnSync(process.execPath, ['--test', '--test-concurrency=1', ...files.map(f => path.join(root,f))],
            {cwd:root, env:{SystemRoot:process.env.SystemRoot, PATH:process.env.PATH, TEMP:temp, TMP:temp, TMPDIR:temp}, stdio:'inherit', timeout:300000});
        return child.status === 0 ? 0 : 1;
    } finally { fs.rmSync(temp,{recursive:true,force:true}); }
}
process.exitCode = main(process.argv.slice(2));
