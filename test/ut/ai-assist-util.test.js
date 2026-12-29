'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {
    hashPreview,
    isAiAssistFeatureEnabled,
    resolveAiAssistConfig,
    safeDestination,
    tokyoDateKey,
    validateAiSearchOption,
} = require('../../dist/model/aiAssist/AiAssistUtil');

const crypto = {
    isEncrypted: value => typeof value === 'string' && value.startsWith('enc:'),
    decrypt: value => value.slice(4),
};

test('AI 機能は既定で無効で、環境変数が機能ごとの設定を上書きする', () => {
    const defaults = resolveAiAssistConfig({}, {}, crypto);
    assert.equal(defaults.naturalSearch.enabled, false);
    assert.equal(defaults.programSummary.enabled, false);
    assert.equal(defaults.recordedQuestion.enabled, false);
    assert.equal(defaults.maxCallsPerDay, 20);
    assert.equal(isAiAssistFeatureEnabled('naturalSearch', {}, {}), false);
    assert.equal(
        isAiAssistFeatureEnabled('naturalSearch', {}, { EPGSTATION_AIASSIST_NATURAL_SEARCH_ENABLED: 'true' }),
        true,
    );

    const resolved = resolveAiAssistConfig(
        {
            aiAssist: {
                naturalSearch: { enabled: true, url: 'http://file/v1', model: 'file', apiKey: 'enc:file-key' },
                maxCallsPerDay: 5,
            },
        },
        {
            EPGSTATION_AIASSIST_NATURAL_SEARCH_ENABLED: 'false',
            EPGSTATION_AIASSIST_NATURAL_SEARCH_URL: 'https://env.example/v1',
            EPGSTATION_AIASSIST_NATURAL_SEARCH_MODEL: 'env-model',
            EPGSTATION_AIASSIST_NATURAL_SEARCH_API_KEY: 'env-key',
            EPGSTATION_AIASSIST_MAX_CALLS_PER_DAY: '9',
        },
        crypto,
    );
    assert.equal(resolved.naturalSearch.enabled, false);
    assert.equal(resolved.naturalSearch.url, 'https://env.example/v1');
    assert.equal(resolved.naturalSearch.model, 'env-model');
    assert.equal(resolved.naturalSearch.apiKey, 'env-key');
    assert.equal(resolved.maxCallsPerDay, 9);

    const unrelatedBrokenKey = resolveAiAssistConfig(
        {
            aiAssist: {
                naturalSearch: { enabled: true, url: 'http://local/v1', model: 'search', apiKey: 'enc:broken' },
                programSummary: { enabled: true, url: 'http://local/v1', model: 'summary' },
            },
        },
        {},
        {
            isEncrypted: value => value.startsWith('enc:'),
            decrypt: () => {
                throw new Error('key unavailable');
            },
        },
    );
    assert.equal(unrelatedBrokenKey.naturalSearch.apiKeyUnavailable, true);
    assert.equal(unrelatedBrokenKey.programSummary.apiKeyUnavailable, false);
});

test('AI の接続先は認証情報や query を許可せず、確認ハッシュは宛先・モデルも固定する', () => {
    assert.equal(safeDestination('https://llm.example/openai/v1/'), 'https://llm.example/openai/v1/chat/completions');
    assert.throws(() => safeDestination('https://user:secret@llm.example/v1'), /AiAssistConfigurationInvalid/);
    assert.throws(() => safeDestination('https://llm.example/v1?key=secret'), /AiAssistConfigurationInvalid/);

    const messages = [{ role: 'user', content: 'query' }];
    const hash = hashPreview('naturalSearch', 'https://one.example/v1/chat/completions', 'model-a', messages);
    assert.notEqual(hash, hashPreview('naturalSearch', 'https://two.example/v1/chat/completions', 'model-a', messages));
    assert.notEqual(hash, hashPreview('naturalSearch', 'https://one.example/v1/chat/completions', 'model-b', messages));
});

test('AI の検索条件は局・ジャンル・期間を検証し、正規表現や未知の命令を破棄する', () => {
    const allowedIds = new Set([101, 102]);
    const idsByName = new Map([
        ['NHK 総合', [101]],
        ['地域局', [102]],
    ]);
    const now = 1800000000000;
    const option = validateAiSearchOption(
        {
            keyword: ' 新番組 ',
            keyRegExp: true,
            ignoreKeyRegExp: true,
            channelNames: ['NHK 総合', '知らない局', '<script>'],
            channelIds: [101, 999],
            genres: [{ genre: 7, subGenre: 1 }, { genre: 99 }, { genre: 2, subGenre: 100 }],
            searchPeriods: [
                { startAt: now, endAt: now + 3600000 },
                { startAt: now - 999999999999, endAt: now },
                { startAt: now + 3600000, endAt: now },
            ],
            durationMin: 60,
            durationMax: 30,
            reserveOption: { enable: true },
            onAirAt: now,
        },
        idsByName,
        allowedIds,
        now,
    );

    assert.deepEqual(option, {
        keyword: '新番組',
        channelIds: [101],
        genres: [{ genre: 7, subGenre: 1 }],
        searchPeriods: [{ startAt: now, endAt: now + 3600000 }],
    });
    assert.equal(Object.hasOwn(option, 'keyRegExp'), false);
    assert.equal(Object.hasOwn(option, 'reserveOption'), false);
});

test('日次利用日は日本時間で算出する', () => {
    assert.equal(tokyoDateKey(Date.UTC(2026, 11, 28, 14, 59)), '2026-12-28');
    assert.equal(tokyoDateKey(Date.UTC(2026, 11, 28, 15, 0)), '2026-12-29');
});
