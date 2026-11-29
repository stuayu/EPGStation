import { Operation } from 'express-openapi';
import ITransferApiModel from '../../../../api/transfer/ITransferApiModel';
import container from '../../../../ModelContainer';
import * as api from '../../../api';
import { handleTransferError } from '../../../../api/transfer/TransferHttp';

export const post: Operation = async (req, res) => {
    try {
        const model = container.get<ITransferApiModel>('ITransferApiModel');
        const id = api.parseRequestParamInt(req.params.id, 'id');
        api.responseJSON(res, 200, await model.retry(id));
    } catch (e) {
        handleTransferError(res, e);
    }
};
post.apiDoc = {
    summary: '転送ジョブを再試行する (FAILED / CANCELLED のみ)',
    tags: ['transfers'],
    parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer', minimum: 1 } }],
    responses: {
        200: { description: '更新後のジョブ' },
        404: { description: '存在しない' },
        409: { description: '状態が合わない' },
    },
};
