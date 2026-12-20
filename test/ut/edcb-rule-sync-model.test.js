'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
require('reflect-metadata');

const EdcbRuleSyncModel = require('../../dist/model/api/edcb/EdcbRuleSyncModel').default;

const stub = impl => {
    const fn = async (...args) => {
        fn.calls.push(args);
        return impl ? impl(...args) : undefined;
    };
    fn.calls = [];
    return fn;
};

const CHANNELS = [{ id: 3231128728, networkId: 32311, serviceId: 28728, channelType: 'GR' }];
const SERVICES = [{ onid: 32311, tsid: 32311, sid: 28728 }];
const rule = (searchOption = {}, reserveOption = {}) => ({
    id: 5,
    isTimeSpecification: false,
    searchOption: { keyword: '新番組', name: true, ...searchOption },
    reserveOption: { enable: true, allowEndLack: true, avoidDuplicate: false, priority: 3, ...reserveOption },
});
const edcbKey = (overrides = {}) => ({
    andKey: 'ニュース', notKey: '', keyDisabled: false, caseSensitive: false, regExp: false, titleOnly: true, contents: [], dates: [],
    serviceKeys: [], aimai: false, notContent: false, notDate: false, freeCa: 0, durationMin: 0, durationMax: 0, chkRecEnd: false, chkRecDay: 6, ...overrides,
});

const create = (overrides = {}) => {
    const logs = { info: [], error: [] };
    const deps = {
        control: {
            getServiceList: stub(async () => SERVICES),
            getAutoAddKey: stub(overrides.getAutoAddKey ?? (async () => ({ key: edcbKey(), priority: 3, startMarginSec: null, endMarginSec: null, recEnabled: true }))),
            addAutoAdd: stub(overrides.addAutoAdd ?? (async () => 88)),
            delAutoAdd: stub(overrides.delAutoAdd),
            chgAutoAdd: stub(overrides.chgAutoAdd),
        },
        ruleApi: {
            get: stub(overrides.get ?? (async () => rule())),
            add: stub(overrides.add ?? (async () => 123)),
            disable: stub(overrides.disable),
            delete: stub(overrides.delete),
        },
        channelDB: { findAll: stub(async () => CHANNELS) },
        logger: { getLogger: () => ({ system: { info: m => logs.info.push(m), error: m => logs.error.push(m) } }) },
    };
    return { model: new EdcbRuleSyncModel(deps.control, deps.ruleApi, deps.channelDB, deps.logger), deps, logs };
};

test('下見: ルール → EDCB は変換の可否と要約を返し、何も書かない', async () => {
    const { model, deps } = create({ get: async () => rule({ channelIds: [3231128728], genres: [{ genre: 6 }], times: [{ start: 18, range: 6, week: 1 }] }) });
    const p = await model.preview('ruleToEdcb', 5);
    assert.deepEqual({ ok: p.ok, kw: p.keyword, svc: p.serviceCount, genre: p.genreCount, time: p.timeCount, prio: p.priority, enabled: p.enabled }, { ok: true, kw: '新番組', svc: 1, genre: 1, time: 1, prio: 3, enabled: true });
    assert.equal(deps.control.addAutoAdd.calls.length, 0);

    const bad = create({ get: async () => rule({ isFree: true }) });
    const q = await bad.model.preview('ruleToEdcb', 5);
    assert.equal(q.ok, false);
    assert.match(q.unsupported.join(), /無料放送/);
});

test('下見: EDCB → ルールも変換の可否を返す。コピー元が無ければ 404', async () => {
    const { model } = create({ getAutoAddKey: async () => ({ key: edcbKey({ chkRecEnd: true }), priority: 2, startMarginSec: null, endMarginSec: null, recEnabled: true }) });
    const p = await model.preview('edcbToRule', 9);
    assert.equal(p.ok, false);
    assert.equal(p.keyword, 'ニュース');
    const missing = create({ get: async () => null });
    await assert.rejects(() => missing.model.preview('ruleToEdcb', 5), err => err.message.startsWith('EdcbControlNotFound'));
});

test('ルール → EDCB: 変換して EDCB に追加する。disableSource なしならルールは変えない', async () => {
    const { model, deps } = create();
    const r = await model.copy({ direction: 'ruleToEdcb', id: 5 });
    assert.deepEqual(r, { copied: true, createdId: 88, failure: null });
    const spec = deps.control.addAutoAdd.calls[0][0];
    assert.equal(spec.key.andKey, '新番組');
    assert.equal(spec.priority, 3);
    assert.equal(deps.ruleApi.disable.calls.length, 0);
});

test('ルール → EDCB: disableSource ならコピーのあとルールを無効にする。無効にできなければ追加した自動予約を削除して元に戻し、削除もできなければ DuplicateRisk', async () => {
    const ok = create();
    await ok.model.copy({ direction: 'ruleToEdcb', id: 5, disableSource: true });
    assert.deepEqual(ok.deps.ruleApi.disable.calls[0], [5]);

    const rolled = create({ disable: async () => { throw new Error('disable failed'); } });
    const r1 = await rolled.model.copy({ direction: 'ruleToEdcb', id: 5, disableSource: true });
    assert.deepEqual({ copied: r1.copied, failure: r1.failure, id: r1.createdId }, { copied: false, failure: 'RolledBack', id: null });
    assert.deepEqual(rolled.deps.control.delAutoAdd.calls[0], [88]);

    const risky = create({ disable: async () => { throw new Error('disable failed'); }, delAutoAdd: async () => { throw new Error('del failed'); } });
    const r2 = await risky.model.copy({ direction: 'ruleToEdcb', id: 5, disableSource: true });
    assert.equal(r2.failure, 'DuplicateRisk');
    assert.equal(r2.createdId, 88);

    // すでに無効なルールは無効化し直さない
    const already = create({ get: async () => rule({}, { enable: false }) });
    await already.model.copy({ direction: 'ruleToEdcb', id: 5, disableSource: true });
    assert.equal(already.deps.ruleApi.disable.calls.length, 0);
});

test('ルール → EDCB: 変換できないものは 400 でコピーしない。重複・許可なしはそのまま上位へ。EDCB の通信失敗は CopyFailed', async () => {
    const bad = create({ get: async () => rule({ isFree: true }) });
    await assert.rejects(() => bad.model.copy({ direction: 'ruleToEdcb', id: 5 }), err => err.message.startsWith('EdcbControlBadRequest'));
    assert.equal(bad.deps.control.addAutoAdd.calls.length, 0);

    const dup = create({ addAutoAdd: async () => { throw new Error('EdcbControlConflict: 同じ'); } });
    await assert.rejects(() => dup.model.copy({ direction: 'ruleToEdcb', id: 5 }), err => err.message.startsWith('EdcbControlConflict'));
    const denied = create({ addAutoAdd: async () => { throw new Error('EdcbControlNotAllowed'); } });
    await assert.rejects(() => denied.model.copy({ direction: 'ruleToEdcb', id: 5 }), err => err.message === 'EdcbControlNotAllowed');

    const down = create({ addAutoAdd: async () => { throw new Error('EdcbRequestFailed: down'); } });
    const r = await down.model.copy({ direction: 'ruleToEdcb', id: 5 });
    assert.equal(r.failure, 'CopyFailed');
    assert.equal(down.deps.ruleApi.disable.calls.length, 0);
});

test('EDCB → ルール: ルールを作る。disableSource なら EDCB の自動予約を無効にし、できなければルールを削除して元に戻す', async () => {
    const { model, deps } = create();
    const r = await model.copy({ direction: 'edcbToRule', id: 9, disableSource: true });
    assert.deepEqual(r, { copied: true, createdId: 123, failure: null });
    assert.equal(deps.ruleApi.add.calls[0][0].searchOption.keyword, 'ニュース');
    assert.deepEqual(deps.control.chgAutoAdd.calls[0], [9, { enabled: false }]);

    const rolled = create({ chgAutoAdd: async () => { throw new Error('chg failed'); } });
    const r1 = await rolled.model.copy({ direction: 'edcbToRule', id: 9, disableSource: true });
    assert.equal(r1.failure, 'RolledBack');
    assert.deepEqual(rolled.deps.ruleApi.delete.calls[0], [123]);

    const risky = create({ chgAutoAdd: async () => { throw new Error('chg failed'); }, delete: async () => { throw new Error('del failed'); } });
    const r2 = await risky.model.copy({ direction: 'edcbToRule', id: 9, disableSource: true });
    assert.equal(r2.failure, 'DuplicateRisk');
    assert.equal(r2.createdId, 123);

    const failed = create({ add: async () => { throw new Error('rule add failed'); } });
    const r3 = await failed.model.copy({ direction: 'edcbToRule', id: 9, disableSource: true });
    assert.equal(r3.failure, 'CopyFailed');
    assert.equal(failed.deps.control.chgAutoAdd.calls.length, 0);

    const bad = create({ getAutoAddKey: async () => ({ key: edcbKey({ freeCa: 1 }), priority: 2, startMarginSec: null, endMarginSec: null, recEnabled: true }) });
    await assert.rejects(() => bad.model.copy({ direction: 'edcbToRule', id: 9 }), err => err.message.startsWith('EdcbControlBadRequest'));
    assert.equal(bad.deps.ruleApi.add.calls.length, 0);
});
