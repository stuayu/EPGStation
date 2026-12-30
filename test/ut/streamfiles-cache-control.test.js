'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('stream files are never cached because their names are reused', () => {
    const source = fs.readFileSync(path.join(__dirname, '../../src/model/service/ServiceServer.ts'), 'utf8');
    const noStore = source.search(/createUrl\('\/streamfiles'\), \(_req, res, next\) => \{\s*res\.setHeader\('Cache-Control', 'no-store'\)/u);
    assert.ok(noStore >= 0);
    assert.ok(noStore < source.indexOf("createUrl('/streamfiles/:filename')"));
});
