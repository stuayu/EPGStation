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

/** 機器の手動登録で、sidecar・同期モデルが投げるエラーを HTTP の状態へ対応させる (文言は返さない) */
const registerErrorStatus = (message: string): number | null => {
    switch (message) {
        case 'DlnaDisabled':
        case 'DLNA_DISABLED':
            return 409;
        case 'INVALID_LOCATION':
        case 'LOCATION_NOT_ALLOWED':
            return 400;
        case 'DEVICE_UNREACHABLE':
        case 'INVALID_UDN':
            return 502;
        case 'SIDECAR_UNAVAILABLE':
            return 503;
        default:
            return null;
    }
};

export const post: Operation = async (req, res) => {
    try {
        const location: unknown = req.body?.location;
        if (typeof location !== 'string') {
            api.responseError(res, { code: 400, message: 'INVALID_LOCATION' });
            return;
        }
        const result = await container.get<IDlnaApiModel>('IDlnaApiModel').registerDevice(location);
        api.responseJSON(res, result.created ? 201 : 200, result);
    } catch (e) {
        const message = api.getErrorMessage(e);
        const status = registerErrorStatus(message);
        if (status !== null) api.responseError(res, { code: status, message });
        else api.responseServerError(res, message);
    }
};
post.apiDoc = {
    summary: '機器記述 URL を指定して DLNA 機器を登録',
    tags: ['dlna'],
    requestBody: {
        required: true,
        content: { 'application/json': { schema: { $ref: '#/components/schemas/DlnaRegisterDeviceOption' } } },
    },
    responses: {
        200: { description: '同じ UDN の既存の機器を更新した' },
        201: { description: '新しく登録した' },
        400: { description: '機器記述 URL が不正 (形式・私的アドレス以外)' },
        409: { description: 'DLNA 無効' },
        502: { description: '機器記述を取得できない' },
        503: { description: 'DLNA の通信用プロセスが利用できない' },
        default: { description: '失敗' },
    },
};
