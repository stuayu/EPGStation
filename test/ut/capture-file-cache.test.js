'use strict';

require('reflect-metadata');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const container = require('../../dist/model/ModelContainer').default;
const file = require('../../dist/model/service/api/captures/{captureId}/file').get;
const thumbnail = require('../../dist/model/service/api/captures/{captureId}/thumbnail').get;

test('認証済みキャプチャの画像と縮小版をブラウザーに保存させない', async t => {
    container.bind('IAuthModel').toConstantValue({ isEnabled: () => true, verify: async () => ({ uid: 7 }) });
    const target = async (userId, id) => {
        assert.equal(userId, 7);
        assert.equal(id, 42);
        return { filePath: __filename, mimeType: 'image/png' };
    };
    container.bind('ICaptureApiModel').toConstantValue({ getFileTarget: target, getThumbnailTarget: target });
    t.after(() => {
        container.unbind('IAuthModel');
        container.unbind('ICaptureApiModel');
    });
    for (const route of [file, thumbnail]) {
        const res = {
            headers: {},
            header(name, value) { this.headers[name] = value; },
            set(headers) { Object.assign(this.headers, headers); },
            status(code) { this.statusCode = code; },
            end() {},
        };
        await route({ method: 'HEAD', headers: {}, params: { captureId: '42' } }, res);
        assert.equal(res.statusCode, 200);
        assert.equal(res.headers['Cache-Control'], 'private, no-store');
    }
});
