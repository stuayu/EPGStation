const { test } = require('node:test');
const assert = require('node:assert/strict');
const { toSafeRequestError, toSafeOpenApiErrorLog } = require('../../dist/util/RequestErrorUtil');

const SECRET = 'deadbeefcafebabe0123456789abcdef';

test('JSON パースエラーの本文と元メッセージを出さない', () => {
    const err = new SyntaxError(`Unexpected token in JSON at position 3: {"privateKey":"${SECRET}"`);
    err.status = 400;
    err.type = 'entity.parse.failed';
    err.body = `{"privateKey":"${SECRET}"`;
    const safe = toSafeRequestError(err);
    assert.deepEqual(safe, { status: 400, type: 'entity.parse.failed', message: 'Invalid JSON body' });
    assert.equal(JSON.stringify(safe).includes(SECRET), false);
});

test('上限超過は 413 を保ち、未知の種別や不正な status は 400 に丸める', () => {
    assert.equal(toSafeRequestError({ status: 413, type: 'entity.too.large' }).status, 413);
    assert.deepEqual(toSafeRequestError({ status: 200, type: `x-${SECRET}` }), {
        status: 400,
        type: null,
        message: 'Invalid request',
    });
    assert.equal(toSafeRequestError(null).status, 400);
});

test('OpenAPI 検証エラーのログに入力値を含めない', () => {
    const log = toSafeOpenApiErrorLog({
        path: 'privateKey',
        errorCode: 'pattern.openapi.requestValidation',
        location: 'body',
        message: 'should match pattern',
        value: SECRET,
        data: SECRET,
    });
    assert.equal(JSON.stringify(log).includes(SECRET), false);
    assert.equal(log.path, 'privateKey');
    assert.deepEqual(toSafeOpenApiErrorLog('x'), { message: 'OpenAPI validation error' });
});

test('multer のサイズ超過は 413 にする', () => {
    assert.deepEqual(toSafeRequestError({ code: 'LIMIT_FILE_SIZE', message: 'File too large' }), { status: 413, type: 'entity.too.large', message: 'Request body too large' });
});

test('入力検証エラーは項目名と理由を残し、入力値だけを落とす', () => {
    const safe = toSafeRequestError({ status: 400, errors: [{ path: 'isHalfWidth', location: 'query', message: "must have required property 'isHalfWidth'", value: SECRET }] });
    assert.deepEqual(safe.errors, [{ path: 'isHalfWidth', location: 'query', message: "must have required property 'isHalfWidth'" }]);
    assert.equal(JSON.stringify(safe).includes(SECRET), false);
});
