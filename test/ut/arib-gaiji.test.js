'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, it } = require('node:test');
const { pathToFileURL } = require('node:url');

// 依存を持たない .ts (型除去で直接読める)
const load = relative => import(pathToFileURL(path.join(__dirname, '../../client/src', relative)).href);
const utilPromise = load('util/aribGaiji.ts');

describe('splitArib (ARIB 外字のバッジ化)', async () => {
    const { splitArib } = await utilPromise;

    it('括弧形式の [字] [新] [再] を色分けしたバッジにする', () => {
        assert.deepEqual(splitArib('[字][新]番組名[再]'), [
            { text: '字', badge: 'arib-badge arib-other' },
            { text: '新', badge: 'arib-badge arib-new' },
            { text: '番組名', badge: null },
            { text: '再', badge: 'arib-badge arib-re' },
        ]);
    });

    it('外字の Unicode 文字も対応表どおりのバッジにする', () => {
        assert.deepEqual(splitArib('番組\u{1F211}\u{1F21F}名\u{1F216}'), [
            { text: '番組', badge: null },
            { text: '字', badge: 'arib-badge arib-other' },
            { text: '新', badge: 'arib-badge arib-new' },
            { text: '名', badge: null },
            { text: '解', badge: 'arib-badge arib-desc' },
        ]);
        assert.deepEqual(splitArib('\u{1F21E}\u{1F221}\u{1F14A}'), [
            { text: '再', badge: 'arib-badge arib-re' },
            { text: '終', badge: 'arib-badge arib-end' },
            { text: 'HV', badge: 'arib-badge arib-other' },
        ]);
    });

    it('対応表に無い外字領域の文字は NFKC で読み替えられるものだけバッジにする', () => {
        assert.deepEqual(splitArib('\u{1F14F}'), [{ text: 'WC', badge: 'arib-badge arib-other' }]);
        assert.deepEqual(splitArib('⚿㊙'), [
            { text: '鍵', badge: 'arib-badge arib-other' },
            { text: '秘', badge: 'arib-badge arib-other' },
        ]);
    });

    it('外字でない括弧や通常の文字列はそのまま残す', () => {
        assert.deepEqual(splitArib('[BS]ニュース(再放送)'), [{ text: '[BS]ニュース(再放送)', badge: null }]);
        assert.deepEqual(splitArib(''), []);
        assert.deepEqual(splitArib('[PV]番組'), [
            { text: 'PV', badge: 'arib-badge arib-other' },
            { text: '番組', badge: null },
        ]);
    });
});
