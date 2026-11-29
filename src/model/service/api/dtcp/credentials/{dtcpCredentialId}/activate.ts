import { Operation } from 'express-openapi';
import { getDtcpRequestContext, respondDtcpError } from '../../../../../api/dtcp/DtcpCredentialHttp';
import * as api from '../../../../api';
export const post: Operation = async (req, res) => {
    try {
        const { model, actor } = await getDtcpRequestContext(req);
        api.responseJSON(res, 200, await model.activate(Number(req.params.dtcpCredentialId), actor));
    } catch (error) {
        respondDtcpError(res, error);
    }
};
post.apiDoc = { summary: 'DTCP 認証情報を有効化', tags: ['dtcp'], responses: { 200: { description: '有効化' } } };
