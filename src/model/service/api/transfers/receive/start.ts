import { Operation } from 'express-openapi';
import ITransferApiModel from '../../../../api/transfer/ITransferApiModel';
import container from '../../../../ModelContainer';
import * as api from '../../../api';
import { handleTransferError } from '../../../../api/transfer/TransferHttp';

export const post: Operation = async (req, res) => {
    try {
        const model = container.get<ITransferApiModel>('ITransferApiModel');
        api.responseJSON(res, 200, await model.startReceive(req.body?.interface));
    } catch (e) {
        handleTransferError(res, e);
    }
};
post.apiDoc = {
    summary: 'ダビング受信を開始する (待受は指定の LAN IPv4 のみ、送信元は登録済み機器のみ)',
    tags: ['transfers'],
    requestBody: {
        required: true,
        content: { 'application/json': { schema: { $ref: '#/components/schemas/TransferReceiveStartOption' } } },
    },
    responses: { 200: { description: '受信の状態' }, 409: { description: '受信中・送信元なし' } },
};
