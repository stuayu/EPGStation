'use strict';

require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const axios = require('axios');
const OpenAiCompatibleChatClient = require('../../dist/model/aiAssist/OpenAiCompatibleChatClient').default;
const { OpenAiCompatibleProviderError } = require('../../dist/model/aiAssist/OpenAiCompatibleChatClient');

test('共通 Chat Completions クライアントは偽応答を読み、Bearer キーをブラウザー向け値へ含めない', async t => {
    const originalPost = axios.post;
    t.after(() => {
        axios.post = originalPost;
    });
    let request;
    axios.post = async (url, body, options) => {
        request = { url, body, options };
        return {
            data: {
                choices: [{ message: { content: '偽の応答' }, finish_reason: 'stop' }],
                usage: { prompt_tokens: 12, completion_tokens: 4 },
            },
        };
    };

    const client = new OpenAiCompatibleChatClient();
    const result = await client.complete({
        url: 'https://llm.example/v1',
        model: 'fake-model',
        apiKey: 'private-test-key',
        timeoutMs: 3000,
        maxTokens: 100,
        messages: [{ role: 'user', content: 'test' }],
    });
    assert.equal(request.url, 'https://llm.example/v1/chat/completions');
    assert.equal(request.options.headers.Authorization, 'Bearer private-test-key');
    assert.equal(request.options.maxRedirects, 0);
    assert.equal(result.content, '偽の応答');
    assert.equal(result.promptTokens, 12);
    assert.equal(JSON.stringify(result).includes('private-test-key'), false);
});

test('通信エラーに URL・API キー・応答本文があっても共通クライアントは伏せたエラーを返す', async t => {
    const originalPost = axios.post;
    t.after(() => {
        axios.post = originalPost;
    });
    axios.post = async () => {
        const error = new Error('request failed https://name:secret@llm.example/v1');
        error.response = { status: 500, data: 'sensitive provider response' };
        throw error;
    };
    const client = new OpenAiCompatibleChatClient();
    await assert.rejects(
        client.complete({
            url: 'https://llm.example/v1',
            model: 'fake-model',
            apiKey: 'private-test-key',
            timeoutMs: 3000,
            maxTokens: 100,
            messages: [{ role: 'user', content: 'private prompt' }],
        }),
        error => {
            assert.equal(error instanceof OpenAiCompatibleProviderError, true);
            assert.equal(error.message, 'AiAssistProviderHttpError:500');
            assert.equal(error.message.includes('private-test-key'), false);
            assert.equal(error.message.includes('sensitive provider response'), false);
            return true;
        },
    );
});

test('タイムアウト時もエラーに URL・API キー・送信本文を含めない', async t => {
    const originalPost = axios.post;
    t.after(() => {
        axios.post = originalPost;
    });
    axios.post = async () => {
        const error = new Error('timeout at https://name:secret@llm.example/v1 for private prompt');
        error.code = 'ETIMEDOUT';
        throw error;
    };
    const client = new OpenAiCompatibleChatClient();
    await assert.rejects(
        client.complete({
            url: 'https://llm.example/v1',
            model: 'fake-model',
            apiKey: 'private-test-key',
            timeoutMs: 1,
            maxTokens: 100,
            messages: [{ role: 'user', content: 'private prompt' }],
        }),
        error => {
            assert.equal(error instanceof OpenAiCompatibleProviderError, true);
            assert.equal(error.message, 'AiAssistProviderUnavailable');
            assert.equal(error.message.includes('private prompt'), false);
            assert.equal(error.message.includes('private-test-key'), false);
            assert.equal(error.message.includes('secret@'), false);
            return true;
        },
    );
});
