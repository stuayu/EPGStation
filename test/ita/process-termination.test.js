'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { test } = require('node:test');
const ProcessUtil = require('../../dist/util/ProcessUtil').default;

test('子プロセスを終了させたときに実際の exit を待つ', async t => {
    const child = spawn(process.execPath, ['-e', `
        process.on('SIGINT', () => setTimeout(() => process.exit(0), 80));
        setInterval(() => {}, 1000);
        console.log('ready');
    `], { stdio: ['ignore', 'pipe', 'pipe'] });
    t.after(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    });
    const [ready] = await once(child.stdout, 'data');
    assert.match(String(ready), /ready/);
    let exited = false;
    child.once('exit', () => { exited = true; });
    await ProcessUtil.kill(child, 0);
    assert.equal(exited, true);
    assert.ok(child.exitCode !== null || child.signalCode !== null);
});
