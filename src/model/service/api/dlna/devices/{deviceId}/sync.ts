import { Operation } from 'express-openapi';
import IDlnaApiModel from '../../../../../api/dlna/IDlnaApiModel';
import container from '../../../../../ModelContainer';
import * as api from '../../../../api';

export const post: Operation = async (req, res) => {
    try {
        const model = container.get<IDlnaApiModel>('IDlnaApiModel');
        const id = api.parseRequestParamInt(req.params.deviceId, 'deviceId');
        api.responseJSON(res, 200, await model.sync(id));
    } catch (e) {
        const message = api.getErrorMessage(e);
        if (message === 'DlnaDisabled') api.responseError(res, { code: 409, message });
        else if (message === 'DlnaDeviceNotFound') api.responseError(res, { code: 404, message });
        else if (message.startsWith('Invalid route parameter') || message.startsWith('Route parameter is outside'))
            api.responseError(res, { code: 400, message });
        else api.responseServerError(res, message);
    }
};
post.apiDoc = {
    summary: 'DLNA devices/{deviceId}/sync.ts',
    tags: ['dlna'],
    parameters: [{ name: 'deviceId', in: 'path', required: true, schema: { type: 'integer', minimum: 1 } }],
    responses: { 200: { description: '成功' }, 409: { description: 'DLNA 無効' }, default: { description: '失敗' } },
};
