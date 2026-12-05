import { Operation } from 'express-openapi';
import container from '../../../../../../../ModelContainer';
import { IExternalServiceProbe } from '../../../../../../../dlna/playback/ExternalServiceProbe';
import * as api from '../../../../../../api';

export const get: Operation = async (req, res) => {
    try {
        const deviceId = api.parseRequestParamInt(req.params.deviceId, 'deviceId');
        const itemId = api.parseRequestParamInt(req.params.itemId, 'itemId');
        const resourceIndex = Number(req.query.resource);
        if (deviceId < 1 || itemId < 1 || !Number.isSafeInteger(resourceIndex) || resourceIndex < 1) {
            api.responseError(res, { code: 400, message: 'Invalid parameter' });
            return;
        }
        const list = await container
            .get<IExternalServiceProbe>('IExternalServiceProbe')
            .probe(deviceId, itemId, resourceIndex);
        api.responseJSON(res, 200, list);
    } catch (err: unknown) {
        api.responseStreamStartError(res, err);
    }
};

get.apiDoc = {
    summary: '外部機器 (DLNA) の録画に含まれるサービスの一覧',
    tags: ['dlna'],
    description:
        '全サービスの録画から、再生するサービスを選ぶための一覧。データの先頭だけを読んで調べ、保存しない。defaultServiceId は、ワンセグを避けた最も大きい映像のサービス。',
    parameters: [
        { name: 'deviceId', in: 'path', required: true, schema: { type: 'integer', minimum: 1 } },
        { name: 'itemId', in: 'path', required: true, schema: { type: 'integer', minimum: 1 } },
        { name: 'resource', in: 'query', required: true, schema: { type: 'integer', minimum: 1 } },
    ],
    responses: {
        200: { description: 'サービスの一覧' },
        400: { description: '引数が不正' },
        404: { description: '録画が存在しない' },
        409: { description: '機器または録画が利用できない' },
        502: { description: '上流エラー' },
        default: {
            description: '予期しないエラー',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
        },
    },
};
