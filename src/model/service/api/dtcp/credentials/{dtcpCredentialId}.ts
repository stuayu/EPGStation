import { Operation } from 'express-openapi';
import { getDtcpRequestContext, respondDtcpError } from '../../../../api/dtcp/DtcpCredentialHttp';
import * as api from '../../../api';
export const put: Operation = async (req, res) => {
    try {
        const { model, actor } = await getDtcpRequestContext(req);
        api.responseJSON(res, 200, await model.update(Number(req.params.dtcpCredentialId), req.body, actor));
    } catch (error) {
        respondDtcpError(res, error);
    }
};
export const del: Operation = async (req, res) => {
    try {
        const { model, actor } = await getDtcpRequestContext(req);
        await model.remove(Number(req.params.dtcpCredentialId), actor);
        res.status(204).end();
    } catch (error) {
        respondDtcpError(res, error);
    }
};
put.apiDoc = {
    summary: 'DTCP 認証情報を更新',
    tags: ['dtcp'],
    requestBody: {
        required: true,
        content: { 'application/json': { schema: { $ref: '#/components/schemas/UpdateDtcpCredentialOption' } } },
    },
    responses: { 200: { description: '更新' } },
};
del.apiDoc = { summary: 'DTCP 認証情報を削除', tags: ['dtcp'], responses: { 204: { description: '削除' } } };
