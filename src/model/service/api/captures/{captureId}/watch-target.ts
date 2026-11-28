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
        const target = await container.get<ICaptureApiModel>('ICaptureApiModel').getWatchTarget(userId, id);
        if (target === null) {
            api.responseError(res, { code: 404, message: 'recording for this capture is not found' });
            return;
        }
        api.responseJSON(res, 200, target);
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
    summary: '撮影位置から録画を開くための情報',
    description:
        '録画 id と動画ファイル id を返す。撮影時に録画が分かっていればそれを、無ければ放送の program id で同じ放送の録画を探す。' +
        '再生位置 (playbackPosition) は確定できたときだけ返し、確定できなければ null (位置を付けずに開く)。録画が見つからなければ 404',
    parameters: [{ name: 'captureId', in: 'path', required: true, schema: { type: 'integer' } }],
    responses: {
        200: {
            description: '録画を開くための情報',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/CaptureWatchTarget' } } },
        },
        404: { description: 'キャプチャまたは対応する録画が存在しない' },
        default: {
            description: '予期しないエラー',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
        },
    },
};
