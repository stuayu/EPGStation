'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');
function load(file, dependencies = {}) {
    const source = fs.readFileSync(path.resolve(__dirname, '../../', file), 'utf8');
    const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
    const module = { exports: {} };
    new Function('require', 'module', 'exports', outputText)(name => dependencies[name] ?? require(name), module, module.exports);
    return module.exports;
}
const dictionary = load('src/util/CommentMuteDictionary.ts');
const color = load('src/util/CommentColorUtil.ts');
const mute = load('src/util/CommentMuteUtil.ts', { './CommentMuteDictionary': dictionary, './CommentColorUtil': color });
const { getJikkyoLiveDelayMs, isJikkyoCommentMuted } = load('client/src/util/JikkyoLiveCommentUtil.ts', { './CommentMuteUtil': mute });
const comment = { text: 'コメント', color: '#FFFFFF', type: 'right', size: 'medium', userId: 'user' };

test('ライブ遅延は放送時刻差・再生バッファ・手動補正を加える', () => {
    assert.equal(getJikkyoLiveDelayMs({ time: 1000, receivedAt: 3000 }, 1500, 0.5), 4000);
    assert.equal(getJikkyoLiveDelayMs(null, 1500, undefined), 1500);
});
test('ライブ遅延は 0 秒以上 60 秒以下に制限する', () => {
    assert.equal(getJikkyoLiveDelayMs(null, 0, -1), 0);
    assert.equal(getJikkyoLiveDelayMs(null, 100000, 0), 60000);
});
test('ミュート設定とコメント属性を共通判定に渡す', () => {
    assert.equal(isJikkyoCommentMuted(comment, null), false);
    assert.equal(isJikkyoCommentMuted(comment, mute.compileCommentMuteSettings({ mutedUserIds: ['user'] })), true);
    assert.equal(isJikkyoCommentMuted({ ...comment, size: 'big' }, mute.compileCommentMuteSettings({ muteBigSize: true })), true);
    assert.equal(isJikkyoCommentMuted(comment, mute.compileCommentMuteSettings({ muteBigSize: true })), false);
});
