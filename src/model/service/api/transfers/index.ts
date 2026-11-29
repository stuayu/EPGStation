import { Operation } from 'express-openapi';
import ITransferApiModel from '../../../api/transfer/ITransferApiModel';
import container from '../../../ModelContainer';
import * as api from '../../api';
import { handleTransferError, parseStateQuery } from '../../../api/transfer/TransferHttp';

export const get: Operation = async (req, res) => {
    try {
        const model = container.get<ITransferApiModel>('ITransferApiModel');
        const offset = typeof req.query.offset === 'number' ? req.query.offset : 0;
        const limit = typeof req.query.limit === 'number' ? req.query.limit : 50;
        api.responseJSON(res, 200, await model.list({ states: parseStateQuery(req.query.state), offset, limit }));
    } catch (e) {
        handleTransferError(res, e);
    }
};

export const post: Operation = async (req, res) => {
    try {
        const model = container.get<ITransferApiModel>('ITransferApiModel');
        api.responseJSON(res, 201, await model.create(req.body));
    } catch (e) {
        handleTransferError(res, e);
    }
};

get.apiDoc = {
    summary: '転送ジョブの一覧 (新しい順)',
    tags: ['transfers'],
    parameters: [
        // 単一値 (state=QUEUED) も複数値 (state=QUEUED&state=FAILED) も受ける。配列だけだと単一値が 400 になる
        {
            name: 'state',
            in: 'query',
            required: false,
            schema: { oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }] },
        },
        { name: 'offset', in: 'query', required: false, schema: { type: 'integer', minimum: 0, default: 0 } },
        {
            name: 'limit',
            in: 'query',
            required: false,
            schema: { type: 'integer', minimum: 1, maximum: 100, default: 50 },
        },
    ],
    responses: { 200: { description: '一覧' }, 403: { description: '管理者のみ' } },
};
post.apiDoc = {
    summary: '転送ジョブを作成する (事前確認の警告には acknowledgeWarnings が必要)',
    tags: ['transfers'],
    requestBody: {
        required: true,
        content: { 'application/json': { schema: { $ref: '#/components/schemas/TransferCreateOption' } } },
    },
    responses: { 201: { description: '作成したジョブ' }, 409: { description: '拒否 (未完了の重複・容量不足など)' } },
};
