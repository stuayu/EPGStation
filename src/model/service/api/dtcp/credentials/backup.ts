import { Operation } from 'express-openapi';
import { getDtcpRequestContext, respondDtcpError } from '../../../../api/dtcp/DtcpCredentialHttp';
import * as api from '../../../api';
export const get: Operation = async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
        const { model, actor } = await getDtcpRequestContext(req);
        api.responseJSON(res, 200, await model.backup(actor));
    } catch (error) {
        respondDtcpError(res, error);
    }
};
get.apiDoc = {
    summary: 'DTCP 認証情報をバックアップ',
    tags: ['dtcp'],
    responses: { 200: { description: '暗号化済みバックアップ' } },
};
