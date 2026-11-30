'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, it } = require('node:test');
const { pathToFileURL } = require('node:url');

// 依存を持たない .ts (型除去で直接読める)
const load = relative => import(pathToFileURL(path.join(__dirname, '../../client/src', relative)).href);
const utilPromise = load('util/AsyncTimeoutUtil.ts');

describe('withTimeout (取得の制限時間)', async () => {
    const util = await utilPromise;

    it('時間内に解決した値をそのまま返す', async () => {
        const value = await util.withTimeout(Promise.resolve(42), 1000);
        assert.equal(value, 42);
    });

    it('時間内に失敗した例外は元の例外のまま伝える (タイムアウトと区別する)', async () => {
        const error = new Error('boom');
        await assert.rejects(util.withTimeout(Promise.reject(error), 1000), error);
    });

    it('応答が返らなければ RequestTimeoutError で失敗する', async () => {
        const never = new Promise(() => {});
        await assert.rejects(util.withTimeout(never, 20), util.RequestTimeoutError);
    });

    it('打ち切った後に元の Promise が解決しても例外にならない', async () => {
        let resolveLater;
        const late = new Promise(resolve => {
            resolveLater = resolve;
        });
        await assert.rejects(util.withTimeout(late, 10), util.RequestTimeoutError);
        resolveLater(1);
        await new Promise(resolve => setTimeout(resolve, 5));
    });
});

describe('resolveFetchErrorMessage (失敗の文言)', async () => {
    const util = await utilPromise;

    it('タイムアウトは再試行を促す文言にする', () => {
        const message = util.resolveFetchErrorMessage(new util.RequestTimeoutError('x'), '取得できませんでした');
        assert.match(message, /再試行/);
    });

    it('それ以外の失敗は既定の文言を使う', () => {
        assert.equal(util.resolveFetchErrorMessage(new Error('x'), '取得できませんでした'), '取得できませんでした');
    });
});
