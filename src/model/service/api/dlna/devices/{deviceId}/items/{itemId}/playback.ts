import { Operation } from 'express-openapi';
import IDlnaApiModel from '../../../../../../../api/dlna/IDlnaApiModel';
import container from '../../../../../../../ModelContainer';
import * as api from '../../../../../../api';

export const get: Operation = async (req, res) => {
    try {
        const deviceId = api.parseRequestParamInt(req.params.deviceId, 'deviceId');
        const itemId = api.parseRequestParamInt(req.params.itemId, 'itemId');
        const model = container.get<IDlnaApiModel>('IDlnaApiModel');
        api.responseJSON(res, 200, await model.getPlaybackAvailability(deviceId, itemId));
    } catch (e) {
        const message = api.getErrorMessage(e);
        if (message === 'DlnaDisabled') api.responseError(res, { code: 409, message });
        else if (message === 'DlnaDeviceNotFound' || message === 'DlnaItemNotFound')
            api.responseError(res, { code: 404, message });
        else if (message.startsWith('Invalid route parameter') || message.startsWith('Route parameter is outside'))
            api.responseError(res, { code: 400, message });
        else api.responseServerError(res, message);
    }
};
get.apiDoc = {
    summary: 'DLNA 録画の再生可否と再生候補の版を取得',
    tags: ['dlna'],
    parameters: [
        { name: 'deviceId', in: 'path', required: true, schema: { type: 'integer', minimum: 1 } },
        { name: 'itemId', in: 'path', required: true, schema: { type: 'integer', minimum: 1 } },
    ],
    responses: {
        200: { description: '再生可否' },
        404: { description: '機器または録画が存在しない' },
        409: { description: 'DLNA 無効' },
        default: { description: '失敗' },
    },
};
