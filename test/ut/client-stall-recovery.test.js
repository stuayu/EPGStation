'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { createRequire } = require('node:module');
const clientRequire = createRequire(path.resolve(__dirname, '../../client/package.json'));
const ts = clientRequire('typescript');
const helperSource = fs.readFileSync(path.resolve(__dirname, '../../client/src/util/HlsKeepAlive.ts'), 'utf8');
const helperJs = ts.transpileModule(helperSource, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
const helperModule = { exports: {} };
new Function('exports', 'module', helperJs)(helperModule.exports, helperModule);
const { startHlsKeepAlive } = helperModule.exports;

/** クライアントのクラスから、指定したメンバーだけを取り出して組み立てる */
function extract(file, className, members, statics, deps = {}) {
    const source = fs.readFileSync(path.resolve(__dirname, '../../client/src', file), 'utf8');
    const tree = ts.createSourceFile('x.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const klass = tree.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === className);
    const body = members.map(name => klass.members.find(member => member.name?.getText(tree) === name).getText(tree));
    const js = ts.transpileModule(`class ${className} { ${body.join('\n')} } ${statics} return ${className};`, {
        compilerOptions: { target: ts.ScriptTarget.ES2020 },
    }).outputText;
    return new Function(...Object.keys(deps), js)(...Object.values(deps));
}

test('終了済みの番組が返ったときは、放送中一覧をすぐ取り直さない', () => {
    const State = extract(
        'model/state/onair/OnAirState.ts',
        'OnAirState',
        ['getUpdateTime'],
        'OnAirState.MIN_UPDATE_TIME = 1000; OnAirState.ENDED_PROGRAM_RETRY_TIME = 10000;',
    );
    const view = new State();
    const at = endAt => ({ schedule: { programs: [{ endAt }] } });
    view.schedules = [at(Date.now() - 30_000), at(Date.now() + 60_000)];
    assert.equal(view.getUpdateTime(), 10_000);
    view.schedules = [at(Date.now() + 500)];
    assert.equal(view.getUpdateTime(), 1000);
});

test('録画 HLS の keep が 404 なら配信の消失を一度だけ通知する', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const State = extract(
        'model/state/recorded/streaming/RecordedHLSStreamingVideoState.ts',
        'RecordedHLSStreamingVideoState',
        ['start', 'setOnStreamLost'],
        'RecordedHLSStreamingVideoState.KEEP_INTERVAL = 10; RecordedHLSStreamingVideoState.REQUEST_TIMEOUT_MS = 1;',
        { startHlsKeepAlive },
    );
    const view = new State();
    let status = 500;
    let lost = 0;
    Object.assign(view, {
        streamId: null,
        isStarting: false,
        streamApiModel: {
            startRecordedHLS: async () => 3,
            keep: async () => {
                throw Object.assign(new Error('keep'), { response: { status } });
            },
        },
    });
    t.mock.method(console, 'error', () => {});
    view.setOnStreamLost(() => lost++);
    await view.start(1, 0, 0);
    const tick = async () => {
        t.mock.timers.tick(10_000);
        await new Promise(resolve => setImmediate(resolve));
    };
    await tick();
    assert.equal(lost, 0);
    status = 404;
    await tick();
    await tick();
    assert.equal(lost, 1);
});
