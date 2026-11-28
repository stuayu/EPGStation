import { Operation } from 'express-openapi';
import { getDtcpRequestContext, respondDtcpError } from '../../../../../api/dtcp/DtcpCredentialHttp';
import * as api from '../../../../api';
export const post: Operation = async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
        const { model, actor } = await getDtcpRequestContext(req);
        api.responseJSON(res, 200, await model.reveal(Number(req.params.dtcpCredentialId), req.body?.password, actor));
    } catch (error) {
        respondDtcpError(res, error);
    }
};
post.apiDoc = {
    summary: 'DTCP 認証情報を表示',
    tags: ['dtcp'],
    requestBody: {
        required: true,
        content: { 'application/json': { schema: { $ref: '#/components/schemas/DtcpRevealOption' } } },
    },
    responses: { 200: { description: '表示' } },
};
