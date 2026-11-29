import { Operation } from 'express-openapi';
import IDlnaApiModel from '../../../../../api/dlna/IDlnaApiModel';
import container from '../../../../../ModelContainer';
import * as api from '../../../../api';

export const get: Operation = async (req, res) => {
    try {
        const model = container.get<IDlnaApiModel>('IDlnaApiModel');
        const id = api.parseRequestParamInt(req.params.deviceId, 'deviceId');
        api.responseJSON(
            res,
            200,
            await model.items(
                id,
                String(req.query.parentId ?? '0'),
                Number(req.query.offset ?? 0),
                Number(req.query.limit ?? 50),
            ),
        );
    } catch (e) {
        const message = api.getErrorMessage(e);
        if (message === 'DlnaDisabled') api.responseError(res, { code: 409, message });
        else if (message === 'DlnaDeviceNotFound') api.responseError(res, { code: 404, message });
        else if (message.startsWith('Invalid route parameter') || message.startsWith('Route parameter is outside'))
            api.responseError(res, { code: 400, message });
        else api.responseServerError(res, message);
    }
};
get.apiDoc = {
    summary: 'DLNA devices/{deviceId}/items.ts',
    tags: ['dlna'],
    parameters: [
        { name: 'deviceId', in: 'path', required: true, schema: { type: 'integer', minimum: 1 } },
        { name: 'parentId', in: 'query', schema: { type: 'string', default: '0' } },
        { name: 'offset', in: 'query', schema: { type: 'integer', minimum: 0, default: 0 } },
        { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 50 } },
    ],
    responses: { 200: { description: '成功' }, 409: { description: 'DLNA 無効' }, default: { description: '失敗' } },
};
