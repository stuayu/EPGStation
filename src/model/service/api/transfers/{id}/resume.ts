import { Operation } from 'express-openapi';
import ITransferApiModel from '../../../../api/transfer/ITransferApiModel';
import container from '../../../../ModelContainer';
import * as api from '../../../api';
import { handleTransferError } from '../../../../api/transfer/TransferHttp';

export const post: Operation = async (req, res) => {
    try {
        const model = container.get<ITransferApiModel>('ITransferApiModel');
        const id = api.parseRequestParamInt(req.params.id, 'id');
        api.responseJSON(res, 200, await model.resume(id));
    } catch (e) {
        handleTransferError(res, e);
    }
};
post.apiDoc = {
    summary: '確認待ちの転送を再開する (受信済みのデータの最終化をやり直す。RECOVERY_REQUIRED の Move のみ)',
    tags: ['transfers'],
    parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer', minimum: 1 } }],
    responses: {
        200: { description: '更新後のジョブ (結果は状態の変化で知る)' },
        404: { description: '存在しない' },
        409: { description: '再開できない (状態・再開情報なし・同じ機器で転送中)' },
        503: { description: 'DLNA の通信用プロセスが利用できない' },
    },
};
