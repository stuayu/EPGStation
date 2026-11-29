import { Operation } from 'express-openapi';
import ITransferApiModel from '../../../../api/transfer/ITransferApiModel';
import container from '../../../../ModelContainer';
import * as api from '../../../api';
import { handleTransferError } from '../../../../api/transfer/TransferHttp';

export const get: Operation = async (_req, res) => {
    try {
        const model = container.get<ITransferApiModel>('ITransferApiModel');
        api.responseJSON(res, 200, await model.receiveStatus());
    } catch (e) {
        handleTransferError(res, e);
    }
};
get.apiDoc = {
    summary: 'ダビング受信の状態 (受信中でなければ null)',
    tags: ['transfers'],
    responses: { 200: { description: '状態' } },
};
