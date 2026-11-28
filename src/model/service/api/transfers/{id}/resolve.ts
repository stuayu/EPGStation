import { Operation } from 'express-openapi';
import ITransferApiModel from '../../../../api/transfer/ITransferApiModel';
import container from '../../../../ModelContainer';
import * as api from '../../../api';
import { handleTransferError } from '../../../../api/transfer/TransferHttp';

export const post: Operation = async (req, res) => {
    try {
        const model = container.get<ITransferApiModel>('ITransferApiModel');
        const id = api.parseRequestParamInt(req.params.id, 'id');
        api.responseJSON(res, 200, await model.resolve(id, req.body?.action));
    } catch (e) {
        handleTransferError(res, e);
    }
};
post.apiDoc = {
    summary: '確認待ちの転送を手動で解決する (complete は保存済みファイルを取り込み、fail は失敗として閉じる)',
    tags: ['transfers'],
    parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer', minimum: 1 } }],
    requestBody: {
        required: true,
        content: { 'application/json': { schema: { $ref: '#/components/schemas/TransferResolveOption' } } },
    },
    responses: { 200: { description: '更新後のジョブ' }, 409: { description: '確認待ちではない' } },
};
