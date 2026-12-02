'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const test = require('node:test');
const clientRequire = createRequire(path.resolve(__dirname, '../../client/package.json'));
const ts = clientRequire('typescript');

/** SocketIOModel を、socket.io-client などを差し替えて読み込む */
function load(created) {
    const source = fs.readFileSync(path.resolve(__dirname, '../../client/src/model/socketio/SocketIOModel.ts'), 'utf8');
    const { outputText } = ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, experimentalDecorators: true, emitDecoratorMetadata: false, target: ts.ScriptTarget.ES2020 },
    });
    const mod = { exports: {} };
    const fakeIo = url => {
        const handlers = {};
        const socket = {
            url,
            closed: false,
            on(event, cb) { (handlers[event] ||= []).push(cb); return socket; },
            off() { return socket; },
            removeAllListeners() { for (const k of Object.keys(handlers)) delete handlers[k]; return socket; },
            close() { socket.closed = true; },
            emitLocal(event, ...args) { (handlers[event] || []).forEach(cb => cb(...args)); },
        };
        created.push(socket);
        return socket;
    };
    const mocks = {
        inversify: { injectable: () => c => c, inject: () => () => {} },
        'socket.io-client': { io: fakeIo },
        '../../util/ApiMutationNotifier': { __esModule: true, default: { addListener() {} } },
        '../../util/Util': { __esModule: true, default: { getSubDirectory: () => '' } },
    };
    new Function('require', 'module', 'exports', 'location', outputText)(
        id => mocks[id] ?? clientRequire(id), mod, mod.exports,
        { protocol: 'http:', hostname: '127.0.0.1', origin: 'http://127.0.0.1:40253' },
    );
    return mod.exports.default;
}

test('候補を一巡するまでは待たず、一巡しても繋がらないときは倍々で最大 30 秒まで延ばす', () => {
    const Model = load([]);
    // 候補 2 つ: 1 回目の切り替え (元の候補から次へ) は待たない
    assert.equal(Model.getSwitchDelay(0, 2), 0);
    assert.equal(Model.getSwitchDelay(1, 2), 1000);
    assert.equal(Model.getSwitchDelay(2, 2), 1000);
    assert.equal(Model.getSwitchDelay(3, 2), 2000);
    assert.equal(Model.getSwitchDelay(5, 2), 4000);
    assert.equal(Model.getSwitchDelay(200, 2), 30000);
    // 候補 1 つは切り替えない前提だが、0 除算にならない
    assert.equal(Model.getSwitchDelay(0, 0), 1000);
});

test('接続できない間の切り替えは待ち時間を延ばし、購読は切り替え中も失われない', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const created = [];
    const Model = load(created);
    const model = new Model({ getConfig: () => ({ socketIOPort: 443, useDedicatedSocketIOPort: false }) });
    model.Iinitialize();
    assert.equal(created.length, 1);
    const got = [];
    model.onUpdateProgram(() => got.push('updated'));

    const failOnce = () => {
        const socket = created[created.length - 1];
        // 切り替えの閾値 (2 回) まで失敗させる
        socket.emitLocal('connect_error', new Error('x'));
        socket.emitLocal('connect_error', new Error('x'));
    };

    failOnce(); // 1 回目の切り替えは待たずに次の候補へ
    t.mock.timers.tick(0);
    assert.equal(created.length, 2);
    assert.equal(created[0].closed, true);

    failOnce(); // 一巡したので 1 秒待つ。待つ間も購読は失われない
    assert.equal(created.length, 2);
    assert.doesNotThrow(() => model.onUpdateProgram(() => got.push('second')));
    t.mock.timers.tick(999);
    assert.equal(created.length, 2);
    t.mock.timers.tick(1);
    assert.equal(created.length, 3);
    // 張り直された接続へ、待っている間に足した購読も引き継がれる
    created[2].emitLocal('updateProgram');
    assert.deepEqual(got, ['updated', 'second']);

    // 接続できたら待ちの段階を戻す
    created[2].emitLocal('connect');
    failOnce();
    t.mock.timers.tick(0);
    assert.equal(created.length, 4);
});
