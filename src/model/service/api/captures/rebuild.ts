import { Operation } from 'express-openapi';
import ICaptureApiModel from '../../../api/capture/ICaptureApiModel';
import IAuthModel from '../../../auth/IAuthModel';
import { getRequestUserId } from '../../../auth/RequestUser';
import container from '../../../ModelContainer';
import * as api from '../../api';

export const post: Operation = async (req, res) => {
    try {
        const userId = await getRequestUserId(req, container.get<IAuthModel>('IAuthModel'));
        api.responseJSON(res, 200, await container.get<ICaptureApiModel>('ICaptureApiModel').rebuild(userId));
    } catch (err: unknown) {
        api.responseServerError(res, api.getErrorMessage(err));
    }
};

post.apiDoc = {
    summary: 'キャプチャ DB の再構築 (管理者限定)',
    tags: ['captures'],
    description:
        'captureStorageRoot を走査し、DB に無い画像を EXIF から登録する。登録済みの画像 (sha256 一致) は触らない。追加した行は実行者の所有になる。処理は同期で、件数が多いと時間がかかる',
    responses: {
        200: {
            description: '再構築の結果 (走査・追加・スキップ・失敗の件数)',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/CaptureRebuildResult' } } },
        },
        default: {
            description: '予期しないエラー',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
        },
    },
};
