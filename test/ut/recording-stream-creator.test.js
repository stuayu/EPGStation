'use strict';
const assert = require('node:assert/strict');
const { PassThrough } = require('node:stream');
const test = require('node:test');
require('reflect-metadata');
const RecordingStreamCreator = require('../../dist/model/operator/recording/RecordingStreamCreator').default;
const IRecordingStreamCreator = require('../../dist/model/operator/recording/IRecordingStreamCreator').default;
const MirakurunBackendProvider = require('../../dist/model/backend/MirakurunBackendProvider').default;

const makeCreator = (logger, config, client) => {
    const provider = new MirakurunBackendProvider(client, config);
    return new RecordingStreamCreator(logger, config, client, { selectPrimaryForStream: () => provider });
};

const logger = {
    system: { info() {}, debug() {}, warn() {}, error() {}, fatal() {} },
};

const reserve = overrides => ({
    id: 1,
    isConflict: true,
    programId: 12345,
    channelId: 67890,
    channelType: 'GR',
    channel: '13',
    startAt: 1780000000000,
    endAt: Date.now() + 10_000,
    allowEndLack: false,
    ...overrides,
});

test('programId 予約は共有 priority を変更せず service stream option を使う', async () => {
    const stream = new PassThrough();
    const calls = [];
    const client = {
        priority: 77,
        getServiceStream: async option => {
            calls.push(option);
            return stream;
        },
        getProgramStream: async () => {
            throw new Error('program stream must not be called');
        },
    };
    const creator = makeCreator(
        { getLogger: () => logger },
        {
            getConfig: () => ({
                recPriority: 9,
                conflictPriority: 4,
                timeSpecifiedEndMargin: 1,
                recording: { shareUpstreamStream: false },
            }),
        },
        { getClient: () => client },
    );
    const result = await creator.create(reserve());
    assert.equal(result, stream);
    assert.equal(client.priority, 77);
    assert.ok(calls[0].signal instanceof AbortSignal);
    assert.deepEqual({ ...calls[0], signal: undefined }, { id: 67890, decode: true, priority: 4, signal: undefined });
    stream.destroy();
});

test('recording セクションで共有キーを省略すると上流を共有し、false で無効になる', async () => {
    for (const [recording, expectedRequests] of [
        [{}, 1],
        [{ shareUpstreamStream: false }, 2],
    ]) {
        const upstream = new PassThrough();
        let requests = 0;
        const creator = makeCreator(
            { getLogger: () => logger },
            { getConfig: () => ({ recPriority: 9, conflictPriority: 4, recording }) },
            {
                getClient: () => ({
                    getServiceStream: async () => {
                        requests++;
                        return upstream;
                    },
                }),
            },
        );
        creator.setTuner([{ index: 0, types: ['GR'] }]);

        await creator.create(reserve({ id: 51, isConflict: false }));
        await creator.create(reserve({ id: 52, isConflict: false }));

        assert.equal(requests, expectedRequests);
        creator.release(51);
        creator.release(52);
        upstream.destroy();
    }
});

test('再接続は元の tuner 枠へ戻り、release で予約枠を解放する', async () => {
    const streams = [new PassThrough(), new PassThrough()];
    let requestCount = 0;
    const creator = makeCreator(
        { getLogger: () => logger },
        { getConfig: () => ({ recPriority: 9, conflictPriority: 4, recording: { shareUpstreamStream: false } }) },
        { getClient: () => ({ getServiceStream: async () => streams[requestCount++] }) },
    );
    creator.setTuner([{ index: 0, types: ['GR'] }, { index: 1, types: ['GR'] }]);
    const input = reserve({ isConflict: false });
    const first = await creator.create(input);
    assert.equal(creator.tuners[0].programs.length, 1);
    first.destroy();
    await new Promise(resolve => setImmediate(resolve));

    const second = await creator.reconnect(input);
    assert.equal(second, streams[1]);
    assert.equal(creator.tuners[0].programs[0].stream, second);
    assert.equal(creator.tuners[1].programs.length, 0);
    creator.release(input.id);
    assert.equal(creator.tuners[0].programs.length, 0);
    second.destroy();
});

test('markClose は最初に付いた close reason を保持する', () => {
    const creator = makeCreator(
        { getLogger: () => logger },
        { getConfig: () => ({ recording: { shareUpstreamStream: false } }) },
        { getClient: () => ({}) },
    );
    const stream = new PassThrough();
    creator.markClose(stream, 'boundary');
    creator.markClose(stream, 'teardown');
    assert.equal(creator.getCloseReason(stream), 'boundary');
    stream.destroy();
});

test('終了理由ごとに ignore / finish / 外部終了の判定を固定する', () => {
    for (const reason of ['superseded', 'obsolete', 'teardown', 'write-error']) {
        assert.equal(IRecordingStreamCreator.getCloseAction(reason), 'ignore', reason);
    }
    for (const reason of ['canceled', 'tuner-handoff', 'boundary', 'scheduled-end']) {
        assert.equal(IRecordingStreamCreator.getCloseAction(reason), 'finish', reason);
    }
    for (const reason of ['reconnect-no-data', null]) {
        assert.equal(IRecordingStreamCreator.getCloseAction(reason), 'inspect', String(reason));
    }
});

test('getTunerId は最初に使える互換チューナーを選ぶ', async () => {
    const creator = makeCreator(
        { getLogger: () => logger },
        { getConfig: () => ({ recording: {} }) },
        { getClient: () => ({}) },
    );
    creator.tuners = [
        { index: 0, types: ['BS'], programs: [] },
        { index: 1, types: ['GR'], programs: [] },
        { index: 2, types: ['GR'], programs: [] },
    ];
    assert.equal(await creator.getTunerId(reserve({ channelType: 'GR' })), 1);
});

test('planner の plannedTunerIndex 欠落時は first-fit にフォールバックし台帳へ登録する', async () => {
    const logs = [];
    const stream = new PassThrough();
    const creator = makeCreator(
        { getLogger: () => ({ ...logger, system: { ...logger.system, info: message => logs.push(message) } }) },
        {
            getConfig: () => ({
                reservation: { scheduler: 'planner' },
                recPriority: 9,
                recording: { shareUpstreamStream: false },
            }),
        },
        { getClient: () => ({ getServiceStream: async () => stream }) },
    );
    creator.setTuner([{ index: 7, types: ['GR'] }]);

    await creator.create(reserve({ id: 70, isConflict: false, plannedTunerIndex: null }));

    assert.deepEqual(creator.getActiveTunerAssignments(), [{ reserveId: 70, tunerIndex: 7 }]);
    assert.ok(logs.some(message => String(message).includes('planner tuner fallback')));
    creator.release(70);
    stream.destroy();
});

test('現状の挙動 (Phase 6 で変更予定): allowEndLack は終了まで15秒以下の録画から枠を明け渡す', async () => {
    const creator = makeCreator(
        { getLogger: () => logger },
        { getConfig: () => ({ recording: {} }) },
        { getClient: () => ({}) },
    );
    const stream = new PassThrough();
    creator.tuners = [
        {
            index: 0,
            types: ['GR'],
            programs: [
                {
                    reserve: reserve({ id: 8, programId: null, allowEndLack: true, endAt: Date.now() + 10_000 }),
                    stream,
                },
            ],
        },
    ];

    assert.equal(await creator.getTunerId(reserve({ id: 9, channel: '14' })), 0);
    assert.equal(stream.destroyed, true);
});

test('program mode を指定した場合だけ切り戻し用 program stream を使う', async () => {
    const stream = new PassThrough();
    let called = null;
    const client = {
        priority: 77,
        getProgramStream: async option => {
            called = option;
            return stream;
        },
        getServiceStream: async () => {
            throw new Error('service stream must not be called');
        },
    };
    const creator = makeCreator(
        { getLogger: () => logger },
        {
            getConfig: () => ({
                recPriority: 9,
                conflictPriority: 4,
                timeSpecifiedEndMargin: 1,
                recording: { programStreamMode: 'program' },
            }),
        },
        { getClient: () => client },
    );
    await creator.create(reserve({ id: 2 }));
    assert.deepEqual({ ...called, signal: undefined }, { id: 12345, decode: true, priority: 4, signal: undefined });
    stream.destroy();
});

test('tuner 割当なし経路でも予定終了で取得済み service stream を閉じる', async () => {
    const stream = new PassThrough();
    const creator = makeCreator(
        { getLogger: () => logger },
        {
            getConfig: () => ({
                recPriority: 9,
                conflictPriority: 4,
                timeSpecifiedEndMargin: 0,
                recording: { shareUpstreamStream: false },
            }),
        },
        { getClient: () => ({ getServiceStream: async () => stream }) },
    );
    const result = await creator.create(reserve({ id: 3, isConflict: false, endAt: Date.now() + 20 }));
    assert.equal(result, stream);
    await new Promise(resolve => stream.once('close', resolve));
    assert.equal(creator.getCloseReason(stream), 'scheduled-end');
});

test('古い同一予約 stream の終了は新しい stream の終了タイマーを消さない', async () => {
    const streams = [new PassThrough(), new PassThrough()];
    const creator = makeCreator(
        { getLogger: () => logger },
        {
            getConfig: () => ({
                recPriority: 9,
                conflictPriority: 4,
                timeSpecifiedEndMargin: 0,
                recording: { shareUpstreamStream: false },
            }),
        },
        { getClient: () => ({ getServiceStream: async () => streams.shift() }) },
    );
    const first = await creator.create(reserve({ id: 4, endAt: Date.now() + 10_000 }));
    const second = await creator.create(reserve({ id: 4, endAt: Date.now() + 30 }));
    first.destroy();
    await new Promise(resolve => second.once('close', resolve));
    assert.equal(creator.getCloseReason(second), 'scheduled-end');
});

test('legacy program stream は Mirakurun の終了境界を維持しハードタイマーを追加しない', async () => {
    const stream = new PassThrough();
    const creator = makeCreator(
        { getLogger: () => logger },
        {
            getConfig: () => ({
                recPriority: 9,
                conflictPriority: 4,
                timeSpecifiedEndMargin: 0,
                recording: { programStreamMode: 'program' },
            }),
        },
        { getClient: () => ({ getProgramStream: async () => stream }) },
    );
    await creator.create(reserve({ id: 5, endAt: Date.now() + 10 }));
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(stream.destroyed, false);
    // legacy は Mirakurun が終了境界を持つので、endAt 変更は何もせず投げもしない
    assert.doesNotThrow(() => creator.changeEndAt(reserve({ id: 5, endAt: Date.now() + 10 })));
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(stream.destroyed, false, 'ハードタイマーを追加していない');
    stream.destroy();
});

test('stream 取得前の endAt 変更 (準備中の延長) は投げずに覚えておく', () => {
    const creator = makeCreator(
        { getLogger: () => logger },
        {
            getConfig: () => ({
                recPriority: 9,
                conflictPriority: 4,
                timeSpecifiedEndMargin: 1,
                recording: { shareUpstreamStream: false },
            }),
        },
        { getClient: () => ({}) },
    );
    // 以前は StreamChangeAtError を投げていた。呼び出し側を待たせないため投げない
    const extended = Date.now() + 600_000;
    assert.doesNotThrow(() => creator.changeEndAt(reserve({ id: 42, endAt: extended })));
    assert.equal(creator.pendingEndAt[42], extended, '新しい endAt を覚えている');
});

test('準備中に延長された endAt が stream 取得時のハードタイマーへ反映される', async () => {
    const stream = new PassThrough();
    const client = { priority: 0, getServiceStream: async () => stream };
    const creator = makeCreator(
        { getLogger: () => logger },
        {
            getConfig: () => ({
                recPriority: 9,
                conflictPriority: 4,
                timeSpecifiedEndMargin: 1,
                recording: { shareUpstreamStream: false },
            }),
        },
        { getClient: () => client },
    );

    const original = reserve({ id: 7, endAt: Date.now() + 300 });
    const extendedEndAt = Date.now() + 3600_000;

    // stream 取得より先に延長が届く
    creator.changeEndAt({ ...original, endAt: extendedEndAt });
    await creator.create(original);

    // 旧 endAt (300ms 後) で閉じられていないこと
    await new Promise(resolve => setTimeout(resolve, 600));
    assert.equal(stream.destroyed, false, '古い endAt でストリームが閉じられていない');
    assert.equal(creator.getCloseReason(stream), null);
    assert.equal(creator.pendingEndAt[7], undefined, '反映後は保留を消す');

    stream.destroy();
});

test('stream 取得後の endAt 変更はそのままハードタイマーを張り直す', async () => {
    const stream = new PassThrough();
    const client = { priority: 0, getServiceStream: async () => stream };
    const creator = makeCreator(
        { getLogger: () => logger },
        {
            getConfig: () => ({
                recPriority: 9,
                conflictPriority: 4,
                timeSpecifiedEndMargin: 1,
                recording: { shareUpstreamStream: false },
            }),
        },
        { getClient: () => client },
    );

    const original = reserve({ id: 8, endAt: Date.now() + 300 });
    await creator.create(original);
    creator.changeEndAt({ ...original, endAt: Date.now() + 3600_000 });

    await new Promise(resolve => setTimeout(resolve, 600));
    assert.equal(stream.destroyed, false, '延長後は古い endAt で閉じない');
    stream.destroy();
});

test('実行時の planned/first-fit は別放送種別の同じ番号を共有しない', async () => {
    const creator = makeCreator(
        { getLogger: () => logger },
        { getConfig: () => ({ reservation: { scheduler: 'planner' } }) },
        { getClient: () => ({}) },
    );
    creator.setTuner([{ index: 5, types: ['GR', 'BS'] }, { index: 7, types: ['BS'] }]);
    creator.tuners[0].programs.push({ reserve: reserve({ id: 10, channelType: 'GR', channel: '13' }), stream: null });
    const next = reserve({ id: 11, channelType: 'BS', channel: '13', plannedTunerIndex: 5 });
    assert.equal(await creator.getTunerId(next), 7);
    assert.equal(await creator.findFirstFitTuner(next), 7);
});

test('チューナー一覧の順序が変わっても実 index と再接続先が変わらない', async () => {
    const streams = [new PassThrough(), new PassThrough()];
    const creator = makeCreator(
        { getLogger: () => logger },
        { getConfig: () => ({ recPriority: 9, recording: { shareUpstreamStream: false } }) },
        { getClient: () => ({ getServiceStream: async () => streams.shift() }) },
    );
    const input = reserve({ id: 81, isConflict: false, plannedTunerIndex: 7 });
    creator.setTuner([{ index: 7, types: ['GR'] }, { index: 9, types: ['GR'] }]);
    const first = await creator.create(input);
    creator.setTuner([{ index: 9, types: ['GR'] }, { index: 7, types: ['GR'] }]);
    assert.deepEqual(creator.getActiveTunerAssignments(), [{ reserveId: 81, tunerIndex: 7 }]);
    first.destroy();
    await new Promise(resolve => setImmediate(resolve));
    const second = await creator.reconnect(input);
    assert.equal(creator.tuners.find(t => t.index === 7).programs[0].stream, second);
    assert.deepEqual(creator.getActiveTunerAssignments(), [{ reserveId: 81, tunerIndex: 7 }]);
    creator.release(81);
    second.destroy();
});

test('消失したチューナーからの再接続は残っている互換枠へ再割当する', async () => {
    const streams = [new PassThrough(), new PassThrough()];
    const creator = makeCreator(
        { getLogger: () => logger },
        { getConfig: () => ({ recPriority: 9, recording: { shareUpstreamStream: false } }) },
        { getClient: () => ({ getServiceStream: async () => streams.shift() }) },
    );
    const input = reserve({ id: 82, isConflict: false, plannedTunerIndex: 7 });
    creator.setTuner([{ index: 7, types: ['GR'] }]);
    const first = await creator.create(input);
    first.destroy();
    await new Promise(resolve => setImmediate(resolve));
    creator.setTuner([{ index: 11, types: ['GR'] }]);
    const second = await creator.reconnect(input);
    assert.deepEqual(creator.getActiveTunerAssignments(), [{ reserveId: 82, tunerIndex: 11 }]);
    creator.release(82);
    second.destroy();
});

test('取得中の一覧更新と取得失敗で別チューナーの台帳を壊さない', async () => {
    let rejectOpen;
    const opening = new Promise((_resolve, reject) => { rejectOpen = reject; });
    const creator = makeCreator(
        { getLogger: () => logger },
        { getConfig: () => ({ recPriority: 9, recording: { shareUpstreamStream: false } }) },
        { getClient: () => ({ getServiceStream: () => opening }) },
    );
    creator.setTuner([{ index: 7, types: ['GR'] }, { index: 9, types: ['GR'] }]);
    const pending = creator.create(reserve({ id: 83, plannedTunerIndex: 7, isConflict: false }));
    const rejected = assert.rejects(pending, /open failed/);
    await new Promise(resolve => setImmediate(resolve));
    creator.setTuner([{ index: 9, types: ['GR'] }, { index: 7, types: ['GR'] }]);
    rejectOpen(new Error('open failed'));
    await rejected;
    assert.equal(creator.tuners.find(t => t.index === 7).programs.length, 0);
    assert.equal(creator.tuners.find(t => t.index === 9).programs.length, 0);
    assert.deepEqual(creator.getActiveTunerAssignments(), []);
    creator.release(83);
});

const makeHandoffCreator = getProgram => {
    const creator = makeCreator(
    { getLogger: () => logger },
    { getConfig: () => ({ reservation: { scheduler: 'planner' } }) },
    { getClient: () => ({ getProgram }) },
    );
    creator.getStreamBackend = () => ({ backendId: require('../../dist/model/backend/IBackendProvider').DEFAULT_BACKEND_ID });
    return creator;
};

test('予定チューナーが使用中でも空き互換枠を優先して末尾を切らない', async () => {
    const stream = new PassThrough();
    const creator = makeHandoffCreator(async () => { throw new Error('must not query'); });
    creator.setTuner([{ index: 7, types: ['GR'] }, { index: 9, types: ['GR'] }]);
    creator.tuners[0].programs.push({ reserve: reserve({ id: 90, allowEndLack: true, endAt: Date.now() + 5000 }), stream });
    try {
        assert.equal(await creator.getTunerId(reserve({ id: 91, channel: '14', plannedTunerIndex: 7 })), 9);
        assert.equal(stream.destroyed, false);
    } finally {
        stream.destroy();
    }
});

test('最新EPGで延長・未定・取得エラー・番組ID不一致の場合は録画を止めない', async () => {
    for (const getProgram of [
        async id => ({ id, startAt: Date.now() - 3600000, duration: 7200000 }),
        async id => ({ id, startAt: Date.now(), duration: 1 }),
        async () => { throw new Error('EPG unavailable'); },
        async id => ({ id: id + 1, startAt: Date.now() - 3600000, duration: 3600000 }),
    ]) {
        const creator = makeHandoffCreator(getProgram);
        creator.setTuner([{ index: 7, types: ['GR'] }]);
        const stream = new PassThrough();
        creator.tuners[0].programs.push({ reserve: reserve({ id: 90, allowEndLack: true, endAt: Date.now() + 5000 }), stream });
        try {
            assert.equal(await creator.getTunerId(reserve({ id: 91, channel: '14', plannedTunerIndex: 7 })), null);
            assert.equal(stream.destroyed, false);
        } finally {
            stream.destroy();
        }
    }
});

test('EPG取得の期限超過でも末尾欠け許可済み録画を保護する', async () => {
    const creator = makeHandoffCreator(() => new Promise(() => {}));
    creator.setTuner([{ index: 7, types: ['GR'] }]);
    const stream = new PassThrough();
    creator.tuners[0].programs.push({ reserve: reserve({ id: 90, allowEndLack: true, endAt: Date.now() + 5000 }), stream });
    try {
        assert.equal(await creator.tryHandoff(creator.tuners[0], reserve({ id: 91, channel: '14' }), Date.now() + 15), false);
        assert.equal(stream.destroyed, false);
    } finally {
        stream.destroy();
    }
});

test('最新EPG照合中の予約延長を台帳に反映し明け渡しを取り消す', async () => {
    let resolveProgram;
    const creator = makeHandoffCreator(() => new Promise(resolve => { resolveProgram = resolve; }));
    creator.setTuner([{ index: 7, types: ['GR'] }]);
    const stream = new PassThrough();
    const oldReserve = reserve({ id: 90, allowEndLack: true, endAt: Date.now() + 5000 });
    creator.tuners[0].programs.push({ reserve: oldReserve, stream });
    const pending = creator.getTunerId(reserve({ id: 91, channel: '14', plannedTunerIndex: 7 }));
    try {
        await new Promise(resolve => setImmediate(resolve));
        const updated = { ...oldReserve, endAt: Date.now() + 3600000 };
        creator.changeEndAt(updated);
        resolveProgram({ id: oldReserve.programId, startAt: Date.now() - 3600000, duration: 3600000 });
        assert.equal(await pending, null);
        assert.equal(stream.destroyed, false);
        assert.equal(creator.tuners[0].programs[0].reserve.endAt, updated.endAt);
    } finally {
        stream.destroy();
    }
});

test('録画準備中で上流取得が完了していない予約は明け渡さない', async () => {
    const creator = makeHandoffCreator(async () => { throw new Error('must not query'); });
    creator.setTuner([{ index: 7, types: ['GR'] }]);
    creator.tuners[0].programs.push({ reserve: reserve({ id: 90, allowEndLack: true, endAt: Date.now() + 5000 }), stream: null });
    assert.equal(await creator.getTunerId(reserve({ id: 91, channel: '14', plannedTunerIndex: 7 })), null);
    assert.equal(creator.tuners[0].programs.length, 1);
});

test('同時開始の異なるTSを同じ台帳チューナーに二重登録しない', async () => {
    const streams = [new PassThrough(), new PassThrough()];
    let next = 0;
    const creator = makeCreator(
        { getLogger: () => logger },
        { getConfig: () => ({ recPriority: 9, recording: { shareUpstreamStream: false } }) },
        { getClient: () => ({ getServiceStream: async () => streams[next++] }) },
    );
    creator.setTuner([{ index: 7, types: ['GR'] }]);
    try {
        await Promise.all([
            creator.create(reserve({ id: 90, channel: '13', isConflict: false, plannedTunerIndex: 7 })),
            creator.create(reserve({ id: 91, channel: '14', isConflict: false, plannedTunerIndex: 7 })),
        ]);
        assert.equal(creator.tuners[0].programs.length, 1);
        assert.equal(creator.getActiveTunerAssignments().length, 1);
    } finally {
        creator.release(90);
        creator.release(91);
        for (const stream of streams) stream.destroy();
    }
});

test('EPG確定済みで許容範囲内なら明け渡しできる', async () => {
    const startAt = Date.now() - 3600000;
    const endAt = startAt + 3605000;
    const creator = makeHandoffCreator(async id => ({ id, startAt, duration: endAt - startAt }));
    creator.setTuner([{ index: 7, types: ['GR'] }]);
    const stream = new PassThrough();
    creator.tuners[0].programs.push({ reserve: reserve({ id: 90, allowEndLack: true, startAt, endAt }), stream });
    try {
        assert.equal(await creator.getTunerId(reserve({ id: 91, channel: '14', plannedTunerIndex: 7 })), 7);
        assert.equal(stream.destroyed, true);
        assert.equal(creator.tuners[0].programs.length, 0);
    } finally {
        stream.destroy();
    }
});

test('末尾欠け上限0は録画途中の明け渡しを禁止する', async () => {
    const creator = makeCreator(
        { getLogger: () => logger },
        { getConfig: () => ({ reservation: { tunerHandoffMaxTailLossSec: 0 } }) },
        { getClient: () => ({ getProgram: async () => { throw new Error('must not query'); } }) },
    );
    creator.setTuner([{ index: 7, types: ['GR'] }]);
    const stream = new PassThrough();
    creator.tuners[0].programs.push({ reserve: reserve({ id: 90, allowEndLack: true, endAt: Date.now() - 1 }), stream });
    try {
        assert.equal(await creator.getTunerId(reserve({ id: 91, channel: '14', plannedTunerIndex: 7 })), null);
        assert.equal(stream.destroyed, false);
    } finally { stream.destroy(); }
});

test('release後の遅延取得はlegacy競合経路も含めて登録されず解放される', async () => {
    for (const scheduler of ['legacy', 'planner']) {
        let finish;
        const stream = new PassThrough();
        const creator = makeCreator(
            { getLogger: () => logger },
            { getConfig: () => ({ reservation: { scheduler }, recording: { shareUpstreamStream: false } }) },
            { getClient: () => ({ getServiceStream: () => new Promise(resolve => { finish = resolve; }) }) },
        );
        creator.setTuner([{ index: 7, types: ['GR'] }]);
        const pending = creator.create(reserve({ id: 99, isConflict: true }));
        const rejected = assert.rejects(pending, /aborted/);
        await new Promise(resolve => setImmediate(resolve));
        creator.release(99);
        finish(stream);
        await rejected;
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(stream.destroyed, true);
        assert.equal(creator.getCloseReason(stream), 'obsolete');
        assert.equal(creator.streamIndex[99], undefined);
        assert.deepEqual(creator.getActiveTunerAssignments(), []);
        assert.equal(creator.pendingOpen.size, 0);
    }
});

test('同一予約の新しい取得を古い遅延完了で上書きしない', async () => {
    const finish = [];
    const oldStream = new PassThrough(), newStream = new PassThrough();
    const creator = makeCreator(
        { getLogger: () => logger },
        { getConfig: () => ({ recording: { shareUpstreamStream: false } }) },
        { getClient: () => ({ getServiceStream: () => new Promise(resolve => finish.push(resolve)) }) },
    );
    creator.setTuner([{ index: 7, types: ['GR'] }]);
    const first = creator.create(reserve({ id: 100 }));
    const rejected = assert.rejects(first, /aborted/);
    await new Promise(resolve => setImmediate(resolve));
    const second = creator.reconnect(reserve({ id: 100 }));
    await new Promise(resolve => setImmediate(resolve));
    finish[1](newStream);
    assert.equal(await second, newStream);
    finish[0](oldStream);
    await rejected;
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(oldStream.destroyed, true);
    assert.equal(newStream.destroyed, false);
    assert.equal(creator.streamIndex[100].stream, newStream);
    assert.equal(creator.tuners[0].programs.length, 1);
    creator.release(100);
    newStream.destroy();
});
