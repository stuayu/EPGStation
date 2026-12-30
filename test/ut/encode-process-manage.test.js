'use strict';

require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const { once } = require('node:events');
const { PassThrough } = require('node:stream');
const EncodeProcessManageModel = require('../../dist/model/service/encode/EncodeProcessManageModel').default;
const Fmp4Packager = require('../../dist/model/service/stream/llhls/Fmp4Packager').default;
const ProcessUtil = require('../../dist/util/ProcessUtil').default;

const box = (type, body) => {
    const header = Buffer.alloc(8);
    header.writeUInt32BE(8 + body.length, 0);
    header.write(type, 4, 'latin1');

    return Buffer.concat([header, body]);
};

const makeFtyp = () => box('ftyp', Buffer.from('isom\x00\x00\x02\x00isomiso6', 'latin1'));

const makeMoov = () => {
    const tkhd = Buffer.alloc(20);
    tkhd.writeUInt32BE(1, 12);
    const mdhd = Buffer.alloc(20);
    mdhd.writeUInt32BE(90000, 12);

    return box('moov', box('trak', Buffer.concat([box('tkhd', tkhd), box('mdia', box('mdhd', mdhd))])));
};

const logger = {
    getLogger: () => ({ encode: { info: () => {}, error: () => {} } }),
};

test('閉じた子プロセス stdin の EPIPE がプロセスへ漏れない', async () => {
    const stdin = new PassThrough();
    ProcessUtil.attachStdinErrorHandler(stdin);
    const error = Object.assign(new Error('write EPIPE'), { code: 'EPIPE' });
    let uncaught = null;
    const uncaughtHandler = value => {
        uncaught = value;
    };
    process.once('uncaughtException', uncaughtHandler);
    stdin.destroy(error);
    await new Promise(resolve => setImmediate(resolve));
    process.removeListener('uncaughtException', uncaughtHandler);
    assert.equal(uncaught, null);
    assert.equal(stdin.destroyed, true);
});

test('字幕 reader の probe 待ち中も配信 stdout の ftyp/moov を Fmp4Packager が先頭から受け取る', async () => {
    const input = Buffer.concat([makeFtyp(), makeMoov()]);
    const script = [
        `const b=Buffer.from(${JSON.stringify(input.toString('base64'))},'base64');`,
        'let i=0;',
        'const t=setInterval(()=>{if(i>=b.length){clearInterval(t);return;}process.stdout.write(b.subarray(i,i+3));i+=3;},1);',
    ].join('');
    const scriptBase64 = Buffer.from(script).toString('base64');
    const model = new EncodeProcessManageModel(logger, { getConfig: () => ({ encodeProcessNum: 1 }) });
    const nodeProcess = await model.create({
        input: null,
        output: null,
        cmd: `${globalThis.process.execPath} -e eval(Buffer.from(process.argv[1],'base64').toString()) ${scriptBase64}`,
        priority: 0,
        // startEncodedTsSubtitleReader() の probe が遅れても stdout を捨てない。
        drainStdout: false,
    });

    // 別 reader の probe を模擬。ここで stdout を読むと主 fMP4 の先頭が失われる。
    await new Promise(resolve => setTimeout(resolve, 25));

    const packager = new Fmp4Packager({ partsPerSegment: 1 });
    const init = new Promise(resolve => packager.once('init', resolve));
    nodeProcess.stdout.pipe(packager);
    const initData = await init;
    assert.equal(initData.subarray(4, 8).toString('latin1'), 'ftyp');
    assert.equal(initData.subarray(makeFtyp().length + 4, makeFtyp().length + 8).toString('latin1'), 'moov');

    await once(nodeProcess, 'exit');
    packager.destroy();
});

test('遅延 kill 完了は、exit handler が削除した隣の子プロセスを配列から誤削除しない', async t => {
    const model = new EncodeProcessManageModel(logger, { getConfig: () => ({ encodeProcessNum: 3 }) });
    const childA = await model.create({
        input: null,
        output: null,
        cmd: `${process.execPath} -e "setInterval(()=>{},1000)"`,
        priority: 0,
    });
    await new Promise(resolve => setTimeout(resolve, 10));
    const childB = await model.create({
        input: null,
        output: null,
        cmd: `${process.execPath} -e "setInterval(()=>{},1000)"`,
        priority: 0,
    });
    t.after(async () => {
        ProcessUtil.kill = realKill;
        await Promise.all([childA, childB].map(child => realKill(child).catch(() => {})));
    });

    const entries = model.childs;
    const entryA = entries.find(item => item.child === childA);
    assert.ok(entryA);
    let releaseKill;
    const killStarted = Promise.withResolvers();
    const killGate = new Promise(resolve => {
        releaseKill = resolve;
    });
    const realKill = ProcessUtil.kill;
    ProcessUtil.kill = async child => {
        if (child === childA) {
            killStarted.resolve();
            await killGate;
        }
    };

    const pendingKill = model.killChild(entryA.processId);
    await killStarted.promise;
    childA.emit('exit', 0, null);
    await new Promise(resolve => setImmediate(resolve));
    releaseKill();
    await pendingKill;

    assert.equal(
        entries.some(item => item.child === childA),
        false,
    );
    assert.equal(
        entries.some(item => item.child === childB),
        true,
    );
});

test('shell pipeline の停止は shell 配下のプロセスも終了する', async t => {
    if (process.platform === 'win32') {
        t.skip('Unix process group cleanup is platform-specific');
        return;
    }
    const fs = require('node:fs');
    const os = require('node:os');
    const path = require('node:path');
    const pidFile = path.join(os.tmpdir(), `epg-pipeline-child-${process.pid}-${Date.now()}`);
    const childScript = [
        'const fs=require("fs"),cp=require("child_process");',
        'const child=cp.spawn(process.execPath,["-e",\'process.on("SIGINT",()=>{});setInterval(()=>{},1000)\'],{stdio:"ignore"});',
        `fs.writeFileSync(${JSON.stringify(pidFile)},String(child.pid));`,
        'process.on("SIGINT",()=>{});setInterval(()=>process.stdout.write("x"),10);',
    ].join('');
    const encoded = Buffer.from(childScript).toString('base64');
    const model = new EncodeProcessManageModel(logger, { getConfig: () => ({ encodeProcessNum: 1 }) });
    const pipeline = await model.create({
        input: null,
        output: null,
        cmd: `${process.execPath} -e "eval(Buffer.from('${encoded}','base64').toString())" | cat > /dev/null`,
        priority: 0,
        drainStdout: false,
    });
    t.after(() => {
        try {
            const childPid = Number(fs.readFileSync(pidFile, 'utf8'));
            process.kill(childPid, 'SIGKILL');
        } catch {}
        try {
            fs.unlinkSync(pidFile);
        } catch {}
    });
    for (let i = 0; i < 100 && !fs.existsSync(pidFile); i++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(fs.existsSync(pidFile), true);
    const descendantPid = Number(fs.readFileSync(pidFile, 'utf8'));

    await ProcessUtil.kill(pipeline, 0);

    let descendantAlive = true;
    for (let i = 0; i < 50; i++) {
        try {
            process.kill(descendantPid, 0);
        } catch {
            descendantAlive = false;
            break;
        }
        await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(descendantAlive, false);
});

test('正常終了した shell pipeline も残ったバックグラウンド子プロセスを回収する', async t => {
    if (process.platform === 'win32') {
        t.skip('Unix process group cleanup is platform-specific');
        return;
    }
    const fs = require('node:fs');
    const os = require('node:os');
    const path = require('node:path');
    const pidFile = path.join(os.tmpdir(), `epg-pipeline-exit-${process.pid}-${Date.now()}`);
    const childScript = [
        'const fs=require("fs"),cp=require("child_process");',
        'const child=cp.spawn(process.execPath,["-e",\'process.on("SIGINT",()=>{});setInterval(()=>{},1000)\'],{stdio:"ignore"});',
        `fs.writeFileSync(${JSON.stringify(pidFile)},String(child.pid));`,
        'setTimeout(()=>process.exit(0),80);',
    ].join('');
    const encoded = Buffer.from(childScript).toString('base64');
    const model = new EncodeProcessManageModel(logger, { getConfig: () => ({ encodeProcessNum: 1 }) });
    const pipeline = await model.create({
        input: null,
        output: null,
        cmd: `${process.execPath} -e "eval(Buffer.from('${encoded}','base64').toString())" | cat > /dev/null`,
        priority: 0,
        drainStdout: false,
    });
    t.after(() => {
        try {
            const childPid = Number(fs.readFileSync(pidFile, 'utf8'));
            process.kill(childPid, 'SIGKILL');
        } catch {}
        try {
            fs.unlinkSync(pidFile);
        } catch {}
        void pipeline;
    });
    for (let i = 0; i < 100 && !fs.existsSync(pidFile); i++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(fs.existsSync(pidFile), true);
    const descendantPid = Number(fs.readFileSync(pidFile, 'utf8'));
    await once(pipeline, 'exit');

    let descendantAlive = true;
    for (let i = 0; i < 400; i++) {
        try {
            process.kill(descendantPid, 0);
        } catch {
            descendantAlive = false;
            break;
        }
        await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(descendantAlive, false);
});
