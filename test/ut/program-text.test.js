'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, it } = require('node:test');
const { pathToFileURL } = require('node:url');

// 依存を持たない .ts (型除去で直接読める)
const load = relative => import(pathToFileURL(path.join(__dirname, '../../client/src', relative)).href);
const utilPromise = load('util/programText.ts');

describe('parseProgramText (拡張説明の見出し分け)', async () => {
    const { parseProgramText, splitLinks } = await utilPromise;

    it('◇見出しで番組内容と出演者を分け、出演者は【】ごとのグループにする', () => {
        const sections = parseProgramText(
            '◇番組内容\n主人公が街へ出る。冒険の始まりである。\n◇出演者\n【出演】田中 太郎（たなか たろう）、山田次郎\n【ナレーション】佐藤花子',
        );
        assert.equal(sections.length, 2);
        assert.equal(sections[0].kind, 'text');
        assert.equal(sections[0].title, '番組内容');
        assert.equal(sections[1].kind, 'cast');
        assert.deepEqual(sections[1].groups, [
            { label: '出演', names: ['田中 太郎（たなか たろう）', '山田次郎'] },
            { label: 'ナレーション', names: ['佐藤花子'] },
        ]);
    });

    it('通し番号の付いた同名見出し (番組内容2) は前の本文へつなぐ', () => {
        const sections = parseProgramText('◇番組内容\n前半。\n◇番組内容2\n後半。');
        assert.equal(sections.length, 1);
        assert.equal(sections[0].title, '番組内容');
        assert.deepEqual(sections[0].paragraphs, ['前半。', '後半。']);
    });

    it('【】のあるスタッフ見出しは staff、無い場合は本文として扱う', () => {
        const staff = parseProgramText('◇スタッフ\n【監督】山田次郎\n【脚本】佐藤花子');
        assert.equal(staff[0].kind, 'staff');
        const text = parseProgramText('◇スタッフ\n制作は〇〇である。');
        assert.equal(text[0].kind, 'text');
    });

    it('見出しのない本文は title 空の text になる', () => {
        const sections = parseProgramText('ただの説明文です。');
        assert.deepEqual(sections, [{ title: '', kind: 'text', paragraphs: ['ただの説明文です。'], groups: [] }]);
    });

    it('splitLinks は URL を切り分け、末尾の句読点は本文へ残す', () => {
        assert.deepEqual(splitLinks('公式は https://example.jp/page。見てね'), [
            { text: '公式は ', href: null },
            { text: 'https://example.jp/page', href: 'https://example.jp/page' },
            { text: '。見てね', href: null },
        ]);
    });
});
