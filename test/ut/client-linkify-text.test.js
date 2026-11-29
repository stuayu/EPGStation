'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const path = require('node:path');
const test = require('node:test');

const clientRequire = createRequire(path.resolve(__dirname, '../../client/package.json'));
const ts = clientRequire('typescript');
const source = fs.readFileSync(path.resolve(__dirname, '../../client/src/util/LinkifyTextUtil.ts'), 'utf8');
const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const loaded = { exports: {} };
new Function('require', 'module', 'exports', outputText)(clientRequire, loaded, loaded.exports);
const { linkifyText } = loaded.exports;

/** 区間を連結すると元の本文に戻ることを確かめる (欠落・重複なし) */
function joined(segments) {
    return segments.map(segment => segment.text).join('');
}

function links(segments) {
    return segments.filter(segment => segment.kind === 'link');
}

test('URL を含まない本文は 1 つの text 区間のまま', () => {
    assert.deepEqual(linkifyText('ただの説明文です'), [{ kind: 'text', text: 'ただの説明文です' }]);
    assert.deepEqual(linkifyText(''), []);
});

test('http / https の URL をリンクにし、前後の本文を残す (日本語混在)', () => {
    const text = '詳細は https://a.example.jp/x です。次に http://b.example.jp/y を見る';
    const segments = linkifyText(text);
    assert.equal(joined(segments), text);
    assert.deepEqual(links(segments), [
        { kind: 'link', text: 'https://a.example.jp/x', href: 'https://a.example.jp/x' },
        { kind: 'link', text: 'http://b.example.jp/y', href: 'http://b.example.jp/y' },
    ]);
});

test('属性破りのペイロード: 引用符で切り、href に ' + "'" + ' や " を入れない (修正前は onmouseover が注入された)', () => {
    const single = linkifyText("http://a.b/x'onmouseover='alert(1)");
    assert.deepEqual(links(single), [{ kind: 'link', text: 'http://a.b/x', href: 'http://a.b/x' }]);
    assert.equal(joined(single), "http://a.b/x'onmouseover='alert(1)");

    const spaced = linkifyText("詳細は http://a.b/x' onmouseover='alert(1)' です");
    assert.equal(joined(spaced), "詳細は http://a.b/x' onmouseover='alert(1)' です");
    assert.deepEqual(links(spaced).map(segment => segment.href), ['http://a.b/x']);

    const double = linkifyText('https://a.b/x"onmouseover="alert(1)');
    assert.deepEqual(links(double).map(segment => segment.href), ['https://a.b/x']);
    assert.equal(joined(double), 'https://a.b/x"onmouseover="alert(1)');
});

test('山括弧・バッククォート・空白・制御文字で URL を切る (タグの注入を URL に含めない)', () => {
    const angle = linkifyText('https://a.b/<img src=x onerror=alert(1)>');
    assert.deepEqual(links(angle).map(segment => segment.href), ['https://a.b/']);
    assert.equal(joined(angle), 'https://a.b/<img src=x onerror=alert(1)>');

    assert.deepEqual(links(linkifyText('https://a.b/x`y')).map(segment => segment.href), ['https://a.b/x']);
    assert.deepEqual(links(linkifyText('https://a.b/x\ty')).map(segment => segment.href), ['https://a.b/x']);
    assert.deepEqual(links(linkifyText('https://a.b/x\ny')).map(segment => segment.href), ['https://a.b/x']);
});

test('javascript: などの scheme はリンクにしない (http / https だけ)', () => {
    for (const text of ['javascript:alert(1)', 'JAVASCRIPT://alert(1)', 'data:text/html,x', 'ftp://a.b/x', 'mailto:a@b.c']) {
        const segments = linkifyText(text);
        assert.equal(links(segments).length, 0, text);
        assert.equal(joined(segments), text);
    }
});

test('& を含む URL は素の & のまま href に入れる (innerHTML の &amp; を混ぜない)', () => {
    const segments = linkifyText('https://a.b/?x=1&y=2');
    assert.deepEqual(links(segments), [{ kind: 'link', text: 'https://a.b/?x=1&y=2', href: 'https://a.b/?x=1&y=2' }]);
});

test('本文の & や &lt; は文字列のまま残す (HTML として解釈しない)', () => {
    const text = '比較 a &lt; b &amp; c';
    const segments = linkifyText(text);
    assert.deepEqual(segments, [{ kind: 'text', text }]);
});

test('全角文字 (括弧・句読点・日本語) で URL を切る', () => {
    assert.deepEqual(links(linkifyText('（https://a.b/x）')).map(segment => segment.href), ['https://a.b/x']);
    assert.deepEqual(links(linkifyText('https://a.b/x。次の文')).map(segment => segment.href), ['https://a.b/x']);
    assert.deepEqual(links(linkifyText('https://a.b/x日本語')).map(segment => segment.href), ['https://a.b/x']);
});

test('閉じ括弧 ) ] } で切り、末尾の句読点は URL に含めない', () => {
    const paren = linkifyText('(https://a.b/x)');
    assert.deepEqual(links(paren).map(segment => segment.href), ['https://a.b/x']);
    assert.equal(joined(paren), '(https://a.b/x)');

    const trailing = linkifyText('見て https://a.b/x.');
    assert.deepEqual(links(trailing).map(segment => segment.href), ['https://a.b/x']);
    assert.equal(joined(trailing), '見て https://a.b/x.');
    assert.deepEqual(links(linkifyText('https://a.b/x?!')).map(segment => segment.href), ['https://a.b/x']);
});

test('連続した URL (区切りなし) は scheme の位置で 2 つに分ける', () => {
    const text = 'https://a.b/1https://a.b/2';
    const segments = linkifyText(text);
    assert.deepEqual(links(segments).map(segment => segment.href), ['https://a.b/1', 'https://a.b/2']);
    assert.equal(joined(segments), text);
});

test('scheme だけ・句読点だけになる入力は URL にしない', () => {
    assert.equal(links(linkifyText('https://.')).length, 0);
    assert.equal(links(linkifyText('https://')).length, 0);
    assert.equal(joined(linkifyText('https://.')), 'https://.');
});

test('どの入力でも区間を連結すると元の本文に戻り、href は http(s) で空白・引用符を含まない', () => {
    const samples = [
        '',
        'a',
        "http://x/'><script>alert(1)</script>",
        'https://a.b/?q=1&r=2 and http://c.d/e(f)g [h] {i}',
        '番組 https://ex.jp/a?b=c。 https://ex.jp/d！ 終わり',
        'HTTPS://UPPER.EXAMPLE/Path http://a/1https://a/2',
        'https:// http:/ http:// https:\\\\x',
    ];
    for (const sample of samples) {
        const segments = linkifyText(sample);
        assert.equal(joined(segments), sample, sample);
        for (const segment of links(segments)) {
            assert.match(segment.href, /^https?:\/\/[^\s"'<>`]+$/i);
            assert.equal(segment.text, segment.href);
        }
    }
});
