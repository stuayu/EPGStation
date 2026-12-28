'use strict';

require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const AiAssistService = require('../../dist/model/aiAssist/AiAssistService').default;

const makeAppSettingDB = () => {
    let entry = null;
    let version = 100;
    return {
        getEntry: async () => entry,
        compareAndSwap: async (_key, expected, value) => {
            if (entry === null ? expected !== null : expected !== entry.updatedAt) return false;
            version++;
            entry = { value, updatedAt: version };
            return true;
        },
        getValue: () => entry?.value ?? null,
    };
};

const makeService = ({
    feature = 'recordedQuestion',
    maxCallsPerDay = 2,
    providerContent,
    recordedExists = true,
} = {}) => {
    const logs = [];
    const sent = [];
    const searches = [];
    let callCount = 0;
    const config = {
        aiAssist: {
            naturalSearch: {
                enabled: feature === 'naturalSearch',
                url: 'https://llm.example/v1',
                model: 'model-search',
            },
            programSummary: {
                enabled: feature === 'programSummary',
                url: 'https://llm.example/v1',
                model: 'model-summary',
            },
            recordedQuestion: {
                enabled: feature === 'recordedQuestion',
                url: 'https://llm.example/v1',
                model: 'model-question',
                apiKey: 'enc:server-secret',
            },
            maxCallsPerDay,
            maxInputChars: 12000,
            maxCaptionChars: 10000,
        },
    };
    const appSettingDB = makeAppSettingDB();
    const service = new AiAssistService(
        { getConfig: () => config },
        {
            isEncrypted: value => typeof value === 'string' && value.startsWith('enc:'),
            decrypt: value => value.slice(4),
        },
        {
            complete: async options => {
                callCount++;
                sent.push(options);
                return {
                    content: providerContent ?? '{"answer":"内容についての回答","citationIndexes":[1,999]}',
                    finishReason: 'stop',
                    promptTokens: 100,
                    completionTokens: 20,
                };
            },
        },
        {
            sample: () => [
                { positionMs: 1000, text: '字幕の内容' },
                { positionMs: 9000, text: '質問の答え' },
            ],
        },
        {
            findId: async id => ({
                id,
                name: '番組名',
                description: '番組の説明',
                extended: '番組の詳細',
                channelId: 101,
                startAt: 1800000000000,
                endAt: 1800003600000,
            }),
        },
        {
            findId: async id =>
                recordedExists
                    ? {
                          id,
                          name: '番組名',
                          description: '説明文',
                          extended: '詳しい内容',
                          channelName: '放送局',
                          startAt: 1800000000000,
                          endAt: 1800003600000,
                      }
                    : null,
        },
        {
            findAll: async () => [{ id: 101, name: 'NHK 総合', channelType: 'GR' }],
            findId: async () => ({ name: 'NHK 総合' }),
        },
        appSettingDB,
        {
            search: async option => {
                searches.push(option);
                return [];
            },
        },
        {
            getLogger: () => ({ system: { info: message => logs.push(message), warn: () => {}, error: () => {} } }),
        },
    );
    return { service, logs, sent, searches, appSettingDB, getCallCount: () => callCount };
};

test('字幕質問はプレビューと同一の送信内容だけを送り、回答時刻を字幕索引へ結び付ける', async () => {
    const context = makeService();
    const option = { feature: 'recordedQuestion', recordedId: 77, prompt: '回答は何分ごろですか？' };
    const preview = await context.service.preview(option);
    const previewText = JSON.stringify(preview);

    assert.equal(preview.destination, 'https://llm.example/v1/chat/completions');
    assert.equal(preview.model, 'model-question');
    assert.equal(preview.apiKeySent, true);
    assert.equal(previewText.includes('server-secret'), false);
    assert.equal(previewText.includes('recordedId'), false);
    assert.match(previewText, /字幕の内容/u);
    assert.match(previewText, /回答は何/u);
    assert.equal(context.getCallCount(), 0);

    const result = await context.service.run({ ...option, previewHash: preview.previewHash });
    assert.equal(result.text, '内容についての回答');
    assert.deepEqual(result.citationPositionsMs, [9000]);
    assert.equal(context.sent[0].apiKey, 'server-secret');
    assert.equal(context.logs.join('\n').includes('server-secret'), false);
    assert.equal(context.logs.join('\n').includes('字幕の内容'), false);
    assert.equal(context.logs.join('\n').includes('回答は何分'), false);
    assert.equal(context.logs.join('\n').includes('feature='), false);
    assert.equal(JSON.stringify(result).includes('server-secret'), false);
});

test('送信後に入力や選択録画が変われば送信を止める', async () => {
    const context = makeService();
    const preview = await context.service.preview({ feature: 'recordedQuestion', recordedId: 77, prompt: '質問 A' });
    await assert.rejects(
        context.service.run({
            feature: 'recordedQuestion',
            recordedId: 77,
            prompt: '質問 B',
            previewHash: preview.previewHash,
        }),
        /AiAssistPreviewChanged/,
    );
    assert.equal(context.getCallCount(), 0);
});

test('日次上限に達した後は外部プロバイダーを呼ばない', async () => {
    const context = makeService({ maxCallsPerDay: 1 });
    const option = { feature: 'recordedQuestion', recordedId: 77, prompt: '質問' };
    const preview = await context.service.preview(option);
    await context.service.run({ ...option, previewHash: preview.previewHash });
    await assert.rejects(
        context.service.run({ ...option, previewHash: preview.previewHash }),
        /AiAssistDailyLimitReached/,
    );
    assert.equal(context.getCallCount(), 1);
});

test('無効な機能は送信内容プレビューの時点で拒否する', async () => {
    const context = makeService({ feature: 'naturalSearch' });
    await assert.rejects(
        context.service.preview({ feature: 'recordedQuestion', recordedId: 77, prompt: '質問' }),
        /AiAssistFeatureDisabled/,
    );
    assert.equal(context.getCallCount(), 0);
});

test('自然文の応答と編集後の条件から許可済み RuleSearchOption だけで通常検索する', async () => {
    const context = makeService({
        feature: 'naturalSearch',
        providerContent:
            '{"keyword":"新番組","channelNames":["NHK 総合","未登録局"],"channelIds":[999],"keyRegExp":true,"reserveOption":{"enable":true}}',
    });
    const option = { feature: 'naturalSearch', prompt: 'NHK の新番組' };
    const preview = await context.service.preview(option);
    const result = await context.service.run({ ...option, previewHash: preview.previewHash });
    assert.deepEqual(result.searchOption, { keyword: '新番組', channelIds: [101] });

    const search = await context.service.search({
        ...result.searchOption,
        keyRegExp: true,
        reserveOption: { enable: true },
    });
    assert.deepEqual(search.searchOption, { keyword: '新番組', channelIds: [101] });
    assert.deepEqual(context.searches, [{ keyword: '新番組', channelIds: [101] }]);
});

test('不正な検索応答は条件へ変換せず、番組検索を実行しない', async () => {
    const context = makeService({ feature: 'naturalSearch', providerContent: '<html>not JSON</html>' });
    const option = { feature: 'naturalSearch', prompt: '新番組' };
    const preview = await context.service.preview(option);
    await assert.rejects(
        context.service.run({ ...option, previewHash: preview.previewHash }),
        /AiAssistInvalidResponse/,
    );
    assert.deepEqual(context.searches, []);
});

test('番組要約の送信内容は選択した番組情報だけに絞り、AI 応答はプレーンテキストで返す', async () => {
    const context = makeService({ feature: 'programSummary', providerContent: '<script>alert(1)</script>要約' });
    const option = { feature: 'programSummary', programId: 55 };
    const preview = await context.service.preview(option);
    const content = JSON.stringify(preview.messages[1]);
    assert.match(content, /番組名/u);
    assert.match(content, /番組の説明/u);
    assert.equal(content.includes('programId'), false);
    assert.equal(content.includes('55'), false);

    const result = await context.service.run({ ...option, previewHash: preview.previewHash });
    assert.equal(result.text, '<script>alert(1)</script>要約');
    assert.equal(context.logs.join('\n').includes('<script>'), false);
});

test('録画が削除済みなら残存した字幕索引だけで質問を処理しない', async () => {
    const context = makeService({ recordedExists: false });
    await assert.rejects(
        context.service.preview({ feature: 'recordedQuestion', recordedId: 77, prompt: '質問' }),
        /AiAssistRecordedNotFound/,
    );
    assert.equal(context.getCallCount(), 0);
});
