'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const DlnaDtcpSourceModel = require('../../dist/model/dlna/server/DlnaDtcpSourceModel').default;
const { DlnaSidecarError } = require('../../dist/model/dlna/sidecar/DlnaSidecarProtocol');

const logger = { getLogger: () => ({ system: { info() {}, warn() {}, error() {} } }) };
const settings = (dtcpSource) => ({ dlnaMediaServer: { dtcpSource }, dlna: { pythonPath: 'python3' } });

const makeSidecar = (behavior = {}) => {
    const calls = [];
    return {
        calls,
        started: 0,
        stopped: 0,
        start() {
            this.started += 1;
        },
        async stop() {
            this.stopped += 1;
        },
        async call(method, params) {
            calls.push({ method, params });
            if (behavior[method]) return behavior[method](params, calls.filter(c => c.method === method).length);
            if (method === 'startDtcpSource') return { akePort: 8300, httpPort: 8301, protocolInfo: 'http-get:*:application/x-dtcp1;DTCP1HOST=192.168.1.10;DTCP1PORT=8300;CONTENTFORMAT=video/mpeg:*' };
            return { registered: params.items?.length ?? 0 };
        },
    };
};

test('無効なら sidecar を起動しない', async () => {
    const sidecar = makeSidecar();
    const model = new DlnaDtcpSourceModel(logger, () => settings({ enabled: false, interface: '192.168.1.10' }), sidecar);
    await model.start();
    assert.equal(sidecar.started, 0);
    assert.equal(model.getProtocolInfo(), null);
});

test('interface が不正なら起動しない', async () => {
    const sidecar = makeSidecar();
    const model = new DlnaDtcpSourceModel(logger, () => settings({ enabled: true, interface: '999.1.1.1' }), sidecar);
    await model.start();
    assert.equal(sidecar.started, 0);
    assert.equal(model.getProtocolInfo(), null);
});

test('認証情報が未設定 (NOT_CONFIGURED) なら広告せず sidecar を止める', async () => {
    const sidecar = makeSidecar({
        startDtcpSource: () => {
            throw new DlnaSidecarError('NOT_CONFIGURED', 'DTCP-IP source credentials are not configured');
        },
    });
    const model = new DlnaDtcpSourceModel(logger, () => settings({ enabled: true, interface: '192.168.1.10' }), sidecar);
    await model.start();
    assert.equal(model.getProtocolInfo(), null);
    assert.equal(sidecar.stopped, 1);
    model.track('1', '/rec/a.ts');
    await model.flush();
    assert.equal(sidecar.calls.filter(c => c.method === 'registerDtcpContent').length, 0);
});

test('起動後は track を flush でまとめて登録し、URL を返す。不正な ID は無視する', async () => {
    const sidecar = makeSidecar();
    const model = new DlnaDtcpSourceModel(logger, () => settings({ enabled: true, interface: '192.168.1.10' }), sidecar);
    await model.start();
    assert.match(model.getProtocolInfo(), /x-dtcp1/);
    assert.equal(model.contentUrl('7'), 'http://192.168.1.10:8301/dtcp/7');
    model.track('7', '/rec/a.ts');
    model.track('8', '/rec/b.ts');
    model.track('../x', '/rec/c.ts');
    await model.flush();
    const register = sidecar.calls.filter(c => c.method === 'registerDtcpContent');
    assert.equal(register.length, 1);
    assert.deepEqual(register[0].params.items, [
        { contentId: '7', path: '/rec/a.ts' },
        { contentId: '8', path: '/rec/b.ts' },
    ]);
    await model.flush();
    assert.equal(sidecar.calls.filter(c => c.method === 'registerDtcpContent').length, 1);
});

test('sidecar 再起動で NOT_RUNNING になったら開始し直して 1 回だけ再試行する', async () => {
    const sidecar = makeSidecar({
        registerDtcpContent: (params, n) => {
            if (n === 1) throw new DlnaSidecarError('NOT_RUNNING', 'DTCP-IP source is not running');
            return { registered: params.items.length };
        },
    });
    const model = new DlnaDtcpSourceModel(logger, () => settings({ enabled: true, interface: '192.168.1.10' }), sidecar);
    await model.start();
    model.track('1', '/rec/a.ts');
    await model.flush();
    assert.deepEqual(sidecar.calls.map(c => c.method), ['startDtcpSource', 'registerDtcpContent', 'startDtcpSource', 'registerDtcpContent']);
});

test('stop で広告を止め sidecar を停止する', async () => {
    const sidecar = makeSidecar();
    const model = new DlnaDtcpSourceModel(logger, () => settings({ enabled: true, interface: '192.168.1.10' }), sidecar);
    await model.start();
    await model.stop();
    assert.equal(model.getProtocolInfo(), null);
    assert.equal(sidecar.stopped, 1);
});

test('ライブは Browse の Host ではなく待受アドレスの /live/{id}.ts として登録する', async () => {
    const sidecar = makeSidecar();
    const model = new DlnaDtcpSourceModel(logger, () => settings({ enabled: true, interface: '192.168.1.10' }), sidecar);
    await model.start();
    model.trackLive('live-9', 'http://100.100.164.86:8200/live/9.ts');
    model.trackLive('live-x', 'not a url');
    await model.flush();
    const register = sidecar.calls.filter(c => c.method === 'registerDtcpContent');
    assert.deepEqual(register[0].params.items, [{ contentId: 'live-9', liveUrl: 'http://192.168.1.10:8200/live/9.ts' }]);
});

test('録画は Browse の Host ではなく待受アドレスの /media/{id}.m2ts として登録し、PN 付きの protocolInfo を返す', async () => {
    const sidecar = makeSidecar();
    const model = new DlnaDtcpSourceModel(logger, () => settings({ enabled: true, interface: '192.168.1.10' }), sidecar);
    assert.equal(model.getRecordedProtocolInfo(), null);
    await model.start();
    assert.match(model.getRecordedProtocolInfo(), /CONTENTFORMAT="video\/vnd\.dlna\.mpeg-tts":DLNA\.ORG_PN=DTCP_MPEG_TS_JP_T;DLNA\.ORG_OP=01;DLNA\.ORG_CI=1;DLNA\.ORG_FLAGS=0171/);
    model.trackMedia('12', 'http://100.100.164.86:8200/media/12.m2ts');
    model.trackMedia('bad id', 'http://100.100.164.86:8200/media/13.m2ts');
    model.trackMedia('14', 'not a url');
    await model.flush();
    const register = sidecar.calls.filter(c => c.method === 'registerDtcpContent');
    assert.deepEqual(register[0].params.items, [{ contentId: '12', mediaUrl: 'http://192.168.1.10:8200/media/12.m2ts' }]);
});
