import { Operation } from 'express-openapi';
import { getDtcpRequestContext, respondDtcpError } from '../../../api/dtcp/DtcpCredentialHttp';
import * as api from '../../api';
export const get: Operation = async (req, res) => {
    try {
        const { model } = await getDtcpRequestContext(req);
        api.responseJSON(res, 200, await model.list());
    } catch (error) {
        respondDtcpError(res, error);
    }
};
export const post: Operation = async (req, res) => {
    try {
        const { model, actor } = await getDtcpRequestContext(req);
        api.responseJSON(res, 201, await model.create(req.body, actor));
    } catch (error) {
        respondDtcpError(res, error);
    }
};
get.apiDoc = { summary: 'DTCP 認証情報一覧', tags: ['dtcp'], responses: { 200: { description: '一覧' } } };
post.apiDoc = {
    summary: 'DTCP 認証情報を登録',
    tags: ['dtcp'],
    requestBody: {
        required: true,
        content: { 'application/json': { schema: { $ref: '#/components/schemas/CreateDtcpCredentialOption' } } },
    },
    responses: { 201: { description: '登録' } },
};
