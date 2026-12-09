'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const EventEmitter = require('node:events');
const ProcessUtil = require('../../dist/util/ProcessUtil').default;
const AmatsukazeCancelController = require('../../dist/model/amatsukaze/AmatsukazeCancelController').default;

test('停止要求は投入後に一度だけ cancel する', () => {
    let cancels = 0;
    const controller = new AmatsukazeCancelController(() => cancels++);
    controller.taskAdded();
    controller.request();
    controller.request();
    assert.equal(cancels, 1);
});

test('投入前の停止要求は投入完了時に cancel する', () => {
    let cancels = 0;
    const controller = new AmatsukazeCancelController(() => cancels++);
    controller.request();
    assert.equal(cancels, 0);
    controller.taskAdded();
    assert.equal(cancels, 1);
});

test('完了後の停止要求は cancel しない', () => {
    let cancels = 0;
    const controller = new AmatsukazeCancelController(() => cancels++);
    controller.taskAdded();
    controller.finish();
    controller.request();
    assert.equal(cancels, 0);
});

const createChild = () => {
    const child = new EventEmitter();
    child.stdin = { end() {} };
    child.stdout = null;
    child.stderr = null;
    child.kills = 0;
    child.kill = () => {
        child.kills += 1;
        return true;
    };
    return child;
};

test('ProcessUtil.kill は子が先に exit したらすぐ resolve し、kill しない', async () => {
    const child = createChild();
    const started = Date.now();
    const killed = ProcessUtil.kill(child, 0, 500);
    child.exitCode = 0;
    child.emit('exit', 0, null);
    await killed;
    assert.ok(Date.now() - started < 100);
    assert.equal(child.kills, 0);
});

test('ProcessUtil.kill は猶予時間後も子が残れば kill する', async () => {
    const child = createChild();
    child.signals = [];
    child.kill = signal => {
        child.kills += 1;
        child.signals.push(signal);
        setTimeout(() => {
            child.signalCode = signal;
            child.emit('exit', null, signal);
        }, 0);
        return true;
    };
    await ProcessUtil.kill(child, 0, 20);
    assert.equal(child.kills, 1);
    assert.deepEqual(child.signals, ['SIGINT']);
});

test('ProcessUtil.kill はシグナル送信後、子プロセスの exit まで待つ', async () => {
    const child = createChild();
    let exited = false;
    child.kill = signal => {
        child.signals.push(signal);
        setTimeout(() => {
            exited = true;
            child.exitCode = 0;
            child.emit('exit', 0, null);
        }, 0);
        return true;
    };
    child.signals = [];

    await ProcessUtil.kill(child, 0, 0);

    assert.equal(exited, true);
    assert.deepEqual(child.signals, ['SIGINT']);
});

test('ProcessUtil.kill は SIGINT を無視する子へ SIGTERM、SIGKILL の順で強制終了を試す', async () => {
    const child = createChild();
    child.signals = [];
    child.kill = signal => {
        child.signals.push(signal);
        if (signal === 'SIGKILL')
            setTimeout(() => {
                child.signalCode = 'SIGKILL';
                child.emit('exit', null, 'SIGKILL');
            }, 0);
        return true;
    };

    await ProcessUtil.kill(child, 0, 0);

    assert.deepEqual(child.signals, ['SIGINT', 'SIGTERM', 'SIGKILL']);
});

test('停止準備が例外になっても exit の監視を残さない', async () => {
    const child = createChild();
    child.stdin.end = () => {
        throw new Error('stdin setup failed');
    };
    await assert.rejects(ProcessUtil.kill(child, 0), /stdin setup failed/);
    assert.equal(child.listenerCount('exit'), 0);
});
