import { Operation } from 'express-openapi';
import IDlnaApiModel from '../../../../api/dlna/IDlnaApiModel';
import container from '../../../../ModelContainer';
import * as api from '../../../api';

export const get: Operation = async (_req, res) => {
    try {
        const model = container.get<IDlnaApiModel>('IDlnaApiModel');
        api.responseJSON(res, 200, await model.devices());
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
    summary: 'DLNA devices/index.ts',
    tags: ['dlna'],
    responses: { 200: { description: '成功' }, 409: { description: 'DLNA 無効' }, default: { description: '失敗' } },
};
