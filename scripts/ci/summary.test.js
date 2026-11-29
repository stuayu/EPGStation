'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { renderSummary } = require('./summary');

test('計測値と成果物サイズを単位付きで表示する', () => {
    const result = renderSummary({ cache: 'hit', install: 12.5, build: 3, test: 4, archive: 5, artifacts: { 'bundle.7z': 1024 } });
    assert.match(result, /hit/);
    assert.match(result, /12\.5 s/);
    assert.match(result, /bundle\.7z/);
    assert.match(result, /1024 bytes/);
});
