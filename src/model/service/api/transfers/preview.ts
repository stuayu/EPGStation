import { Operation } from 'express-openapi';
import ITransferApiModel from '../../../api/transfer/ITransferApiModel';
import container from '../../../ModelContainer';
import * as api from '../../api';
import { handleTransferError } from '../../../api/transfer/TransferHttp';

export const post: Operation = async (req, res) => {
    try {
        const model = container.get<ITransferApiModel>('ITransferApiModel');
        api.responseJSON(res, 200, await model.preview(req.body));
    } catch (e) {
        handleTransferError(res, e);
    }
};
post.apiDoc = {
    summary: '転送の事前確認 (Move はしない。機器へ probe のみ)',
    tags: ['transfers'],
    requestBody: {
        required: true,
        content: { 'application/json': { schema: { $ref: '#/components/schemas/TransferPreviewOption' } } },
    },
    responses: { 200: { description: '事前確認の結果' }, 404: { description: '機器が無い' } },
};
