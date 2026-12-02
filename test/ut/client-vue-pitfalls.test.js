'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const SRC = path.resolve(__dirname, '../../client/src');

function walk(dir) {
    const files = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) files.push(...walk(full));
        else if (/\.(vue|ts)$/.test(entry.name)) files.push(full);
    }
    return files;
}

function scan(extPattern, linePattern) {
    const hits = [];
    for (const file of walk(SRC)) {
        if (!extPattern.test(file)) continue;
        fs.readFileSync(file, 'utf8').split('\n').forEach((line, index) => {
            if (linePattern.test(line)) hits.push(`${path.relative(SRC, file)}:${index + 1}`);
        });
    }
    return hits;
}

test('テンプレートのイベントへ State / Model / Api のメソッドを括弧なしで渡さない (this が失われる)', () => {
    // 例: @update:model-value="searchState.setTimeSpecification" は this が undefined になり、操作のたびに TypeError になる
    const hits = scan(/\.vue$/, /(@|v-on:)[A-Za-z:.-]+="[a-z][A-Za-z0-9_]*(State|Model|Api)\.[A-Za-z0-9_]+"/);
    assert.deepEqual(hits, []);
});

test('$refs の存在確認を `typeof ... === undefined` だけで済ませない (Vue は破棄後に null へ戻すため null を通してしまう)', () => {
    const hits = scan(/\.(vue|ts)$/, /typeof this\.\$refs\.\w+ (===|!==) 'undefined'/);
    assert.deepEqual(hits, []);
});
