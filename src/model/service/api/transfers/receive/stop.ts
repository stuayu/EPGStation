import { Operation } from 'express-openapi';
import ITransferApiModel from '../../../../api/transfer/ITransferApiModel';
import container from '../../../../ModelContainer';
import { handleTransferError } from '../../../../api/transfer/TransferHttp';
import * as api from '../../../api';

export const post: Operation = async (_req, res) => {
    try {
        const model = container.get<ITransferApiModel>('ITransferApiModel');
        api.responseJSON(res, 200, await model.stopReceive());
    } catch (e) {
        handleTransferError(res, e);
    }
};
post.apiDoc = {
    summary: 'ダビング受信を停止する',
    tags: ['transfers'],
    responses: { 200: { description: '停止結果' } },
};
