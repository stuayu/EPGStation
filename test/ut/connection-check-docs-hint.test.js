'use strict';

require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');

const ConnectionCheckModel = require('../../dist/model/ConnectionCheckModel').default;

const createModel = ({ getStatusImpl, getDocsImpl }) => {
    const warnLogs = [];
    const logger = {
        getLogger: () => ({
            system: {
                info: () => {},
                debug: () => {},
                warn: msg => warnLogs.push(String(msg)),
                error: () => {},
                fatal: () => {},
            },
        }),
    };
    const mirakurunClient = {
        getStatus: getStatusImpl,
        getDocs: getDocsImpl ?? (async () => ({})),
    };
    const mirakurunClientModel = { getClient: () => mirakurunClient };
    const dbOperator = { checkConnection: async () => {} };

    return {
        model: new ConnectionCheckModel(logger, mirakurunClientModel, dbOperator),
        warnLogs,
    };
};

test('getStatus() が成功すれば true を返し、リトライやログは発生しない', async () => {
    const { model, warnLogs } = createModel({
        getStatusImpl: async () => ({}),
    });

    const result = await model.checkMirakurun();

    assert.equal(result, true);
    assert.equal(warnLogs.length, 0);
});

test('operationId とは無関係なエラーでは docs に関する追加ログを出さない', async () => {
    const { model, warnLogs } = createModel({
        getStatusImpl: async () => {
            throw new Error('ECONNREFUSED');
        },
    });

    const result = await model.checkMirakurun();

    assert.equal(result, false);
    assert.equal(
        warnLogs.some(msg => msg.includes('/docs')),
        false,
    );
});

test('operationId 解決失敗のエラーでは docs は取得できたが内容が一致しない旨のログを出す', async () => {
    const { model, warnLogs } = createModel({
        getStatusImpl: async () => {
            throw new Error('operationId "getStatus" is not found.');
        },
        getDocsImpl: async () => ({ paths: {} }),
    });

    const result = await model.checkMirakurun();

    assert.equal(result, false);
    assert.equal(
        warnLogs.some(msg => msg.includes('/docs') && msg.includes('一致しない')),
        true,
    );
});

test('operationId 解決失敗かつ docs 自体も取得できない場合は docs が取得できない旨のログを出す', async () => {
    const { model, warnLogs } = createModel({
        getStatusImpl: async () => {
            throw new Error('operationId "getStatus" is not found.');
        },
        getDocsImpl: async () => {
            throw new Error('Failed to get "/docs".');
        },
    });

    const result = await model.checkMirakurun();

    assert.equal(result, false);
    assert.equal(
        warnLogs.some(msg => msg.includes('/docs') && msg.includes('取得できない')),
        true,
    );
});

test('checkDB() は接続確認に失敗している間リトライし、成功したら戻る', async () => {
    let attempts = 0;
    const logger = {
        getLogger: () => ({
            system: { info: () => {}, debug: () => {}, warn: () => {}, error: () => {}, fatal: () => {} },
        }),
    };
    const mirakurunClientModel = { getClient: () => ({}) };
    const dbOperator = {
        checkConnection: async () => {
            attempts++;
            if (attempts < 2) {
                throw new Error('not yet connected');
            }
        },
    };
    const model = new ConnectionCheckModel(logger, mirakurunClientModel, dbOperator);

    await model.checkDB();

    assert.equal(attempts, 2);
});

test('docs エンドポイントが 404 の場合も docs 起因のログを出す', async () => {
    const { model, warnLogs } = createModel({
        getStatusImpl: async () => {
            throw { status: 404, statusText: 'Not Found' };
        },
        getDocsImpl: async () => {
            throw { status: 404, statusText: 'Not Found' };
        },
    });

    const result = await model.checkMirakurun();

    assert.equal(result, false);
    assert.equal(
        warnLogs.some(msg => msg.includes('/docs')),
        true,
    );
});

test('confirmed query/config failures halt once without SQL or credentials, connection and SQLite lock still retry', async () => {
    const cases = [
        [{ name:'QueryFailedError',query:'CREATE TABLE confidential',driverError:{code:'ER_TABLE_EXISTS_ERROR'} }, 'DatabaseInitializationRequiresReview'],
        [{ code:'ER_ACCESS_DENIED_ERROR',message:'password-confidential' }, 'DatabaseConfigurationRequiresReview'],
        [{ name:'QueryFailedError',query:'select 1',driverError:{code:'ECONNRESET'} }, null],
        [{ name:'QueryFailedError',driverError:{code:'SQLITE_BUSY'} }, null],
    ];
    for(const [err,reason] of cases) {
        let attempts=0;const logs=[],append=x=>logs.push(String(x));
        const m=new ConnectionCheckModel({getLogger:()=>({system:{error:append,info:append,warn:append}})}, {getClient:()=>({})},
            {checkConnection:async()=>{if(++attempts===1)throw err;}});
        if(reason) {await assert.rejects(m.checkDB(),{message:reason});assert.equal(attempts,1);}
        else {await m.checkDB();assert.equal(attempts,2);}
        assert.equal(logs.some(x=>x.includes('confidential')),false);
    }
});
