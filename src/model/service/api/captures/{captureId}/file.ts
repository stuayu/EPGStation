import { Operation } from 'express-openapi';
import * as apid from '../../../../../../api';
import ICaptureApiModel from '../../../../api/capture/ICaptureApiModel';
import IAuthModel from '../../../../auth/IAuthModel';
import { getRequestUserId } from '../../../../auth/RequestUser';
import { resolveCaptureHttpError } from '../../../../capture/CaptureErrorUtil';
import container from '../../../../ModelContainer';
import * as api from '../../../api';

export const get: Operation = async (req, res) => {
    try {
        const id: apid.CaptureId = api.parseRequestParamInt(req.params.captureId, 'captureId');
        const userId = await getRequestUserId(req, container.get<IAuthModel>('IAuthModel'));
        const target = await container.get<ICaptureApiModel>('ICaptureApiModel').getFileTarget(userId, id);
        // 画像は内容 (sha256) で名前が決まるため変わらない。ただし他人に見せないよう private にする
        res.header('Cache-Control', 'private, max-age=86400');
        api.responseFile(req, res, target.filePath, target.mimeType);
    } catch (err: unknown) {
        const message = api.getErrorMessage(err);
        const httpError = resolveCaptureHttpError(message);
        if (httpError !== null) {
            api.responseError(res, httpError);
        } else {
            api.responseServerError(res, message);
        }
    }
};

get.apiDoc = {
    summary: 'キャプチャの画像本体',
    tags: ['captures'],
    parameters: [{ name: 'captureId', in: 'path', required: true, schema: { type: 'integer' } }],
    responses: {
        200: {
            description: '画像 (Content-Type は保存時の種別)',
            content: {
                'image/jpeg': { schema: { type: 'string', format: 'binary' } },
                'image/png': { schema: { type: 'string', format: 'binary' } },
            },
        },
        404: { description: 'キャプチャまたは画像ファイルが存在しない' },
        default: {
            description: '予期しないエラー',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
        },
    },
};
