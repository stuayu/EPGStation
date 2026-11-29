import { Operation } from 'express-openapi';
import ITransferApiModel from '../../../api/transfer/ITransferApiModel';
import container from '../../../ModelContainer';
import * as api from '../../api';
import { handleTransferError } from '../../../api/transfer/TransferHttp';

export const get: Operation = async (req, res) => {
    try {
        const model = container.get<ITransferApiModel>('ITransferApiModel');
        const id = api.parseRequestParamInt(req.params.id, 'id');
        api.responseJSON(res, 200, await model.detail(id));
    } catch (e) {
        handleTransferError(res, e);
    }
};
get.apiDoc = {
    summary: '転送ジョブの詳細と履歴',
    tags: ['transfers'],
    parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer', minimum: 1 } }],
    responses: { 200: { description: '詳細' }, 404: { description: '存在しない' } },
};
