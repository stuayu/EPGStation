'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const ts = require('typescript');

function loadGetters() {
    const source = fs.readFileSync('client/src/components/video/BaseVideo.ts', 'utf8');
    const parsed = ts.createSourceFile('BaseVideo.ts', source, ts.ScriptTarget.Latest, true);
    const base = parsed.statements.find(statement => ts.isClassDeclaration(statement) && statement.name?.text === 'BaseVideo');
    const names = ['getJikkyoConnectionState', 'getCommentStats'];
    const methods = names.map(name => {
        const method = base.members.find(member => member.name?.getText(parsed) === name);
        assert.ok(method, `${name} が公開されている`);
        return method.getText(parsed);
    });
    const js = ts.transpile(`class TestVideo { ${methods.join('\n')} }`, { target: ts.ScriptTarget.ES2022 });
    return new Function(`${js}; return TestVideo`)();
}

test('実況クライアントとスケジューラが無い間は null を返す', () => {
    const Video = loadGetters();
    const video = new Video();
    video.jikkyoCommentClient = null;
    video.commentScheduler = null;
    assert.equal(video.getJikkyoConnectionState(), null);
    assert.equal(video.getCommentStats(), null);
});

test('実況クライアントとスケジューラの現在値を返す', () => {
    const Video = loadGetters();
    const video = new Video();
    const stats = { received: 2, rendered: 1, queued: 1 };
    video.jikkyoCommentClient = { getState: () => 'reconnecting' };
    video.commentScheduler = { getStats: () => stats };
    assert.equal(video.getJikkyoConnectionState(), 'reconnecting');
    assert.deepEqual(video.getCommentStats(), stats);
});
