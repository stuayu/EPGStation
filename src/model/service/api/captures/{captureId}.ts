import { Operation } from 'express-openapi';
import * as apid from '../../../../../api';
import ICaptureApiModel from '../../../api/capture/ICaptureApiModel';
import IAuthModel from '../../../auth/IAuthModel';
import { getRequestUserId } from '../../../auth/RequestUser';
import { resolveCaptureHttpError } from '../../../capture/CaptureErrorUtil';
import container from '../../../ModelContainer';
import * as api from '../../api';

const getModel = () => container.get<ICaptureApiModel>('ICaptureApiModel');

const handleError = (res: any, err: unknown): void => {
    const message = api.getErrorMessage(err);
    const httpError = resolveCaptureHttpError(message);
    if (httpError !== null) {
        api.responseError(res, httpError);
    } else {
        api.responseServerError(res, message);
    }
};

const captureIdParameter = {
    name: 'captureId',
    in: 'path',
    required: true,
    schema: { type: 'integer' },
};

export const get: Operation = async (req, res) => {
    try {
        const id: apid.CaptureId = api.parseRequestParamInt(req.params.captureId, 'captureId');
        const userId = await getRequestUserId(req, container.get<IAuthModel>('IAuthModel'));
        api.responseJSON(res, 200, await getModel().getItem(userId, id));
    } catch (err: unknown) {
        handleError(res, err);
    }
};

get.apiDoc = {
    summary: 'キャプチャ 1 件の取得',
    tags: ['captures'],
    parameters: [captureIdParameter],
    responses: {
        200: {
            description: 'キャプチャ',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/CaptureItem' } } },
        },
        404: { description: 'キャプチャが存在しない (他の利用者のものも含む)' },
        default: {
            description: '予期しないエラー',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
        },
    },
};

export const patch: Operation = async (req, res) => {
    try {
        const id: apid.CaptureId = api.parseRequestParamInt(req.params.captureId, 'captureId');
        const userId = await getRequestUserId(req, container.get<IAuthModel>('IAuthModel'));
        api.responseJSON(res, 200, await getModel().update(userId, id, req.body));
    } catch (err: unknown) {
        handleError(res, err);
    }
};

patch.apiDoc = {
    summary: 'キャプチャのお気に入り・タグの更新',
    tags: ['captures'],
    description: 'favorite と tags のどちらか、または両方を送る。tags は送った値で全置換する',
    parameters: [captureIdParameter],
    requestBody: {
        content: { 'application/json': { schema: { $ref: '#/components/schemas/CaptureUpdateOption' } } },
        required: true,
    },
    responses: {
        200: {
            description: '更新後のキャプチャ',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/CaptureItem' } } },
        },
        404: { description: 'キャプチャが存在しない' },
        default: {
            description: '予期しないエラー',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
        },
    },
};

// クライアントの RepositoryModel は PUT しか持たないため、同じ処理を PUT でも受ける (SNS 連携の更新と同じ流儀)
export const put: Operation = patch;

export const del: Operation = async (req, res) => {
    try {
        const id: apid.CaptureId = api.parseRequestParamInt(req.params.captureId, 'captureId');
        const userId = await getRequestUserId(req, container.get<IAuthModel>('IAuthModel'));
        await getModel().delete(userId, id);
        api.responseJSON(res, 200, { code: 200 });
    } catch (err: unknown) {
        handleError(res, err);
    }
};

del.apiDoc = {
    summary: 'キャプチャの削除',
    tags: ['captures'],
    description: 'DB の行・タグ・画像ファイル・サムネイルキャッシュを削除する',
    parameters: [captureIdParameter],
    responses: {
        200: { description: '削除した' },
        404: { description: 'キャプチャが存在しない' },
        default: {
            description: '予期しないエラー',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
        },
    },
};
