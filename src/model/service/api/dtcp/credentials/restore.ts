import { Operation } from 'express-openapi';
import { getDtcpRequestContext, respondDtcpError } from '../../../../api/dtcp/DtcpCredentialHttp';
import * as api from '../../../api';
export const post: Operation = async (req, res) => {
    try {
        const { model, actor } = await getDtcpRequestContext(req);
        api.responseJSON(res, 200, await model.restore(req.body, actor));
    } catch (error) {
        respondDtcpError(res, error);
    }
};
post.apiDoc = {
    summary: 'DTCP 認証情報を復元',
    tags: ['dtcp'],
    requestBody: {
        required: true,
        content: { 'application/json': { schema: { $ref: '#/components/schemas/DtcpCredentialBackup' } } },
    },
    responses: { 200: { description: '復元' } },
};
