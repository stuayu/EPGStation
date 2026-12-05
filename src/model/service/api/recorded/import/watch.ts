import { Operation } from 'express-openapi';
import IRecordedApiModel from '../../../../api/recorded/IRecordedApiModel';
import container from '../../../../ModelContainer';
import * as api from '../../../api';

export const get: Operation = async (_req, res) => {
    const recordedApiModel = container.get<IRecordedApiModel>('IRecordedApiModel');
    try {
        api.responseJSON(res, 200, await recordedApiModel.getImportWatchStatus());
    } catch (err: unknown) {
        const message = api.getErrorMessage(err);
        if (message === 'ExternalFileImportFeatureIsDisabled')
            api.responseError(res, { code: 404, message: 'external file import feature is disabled' });
        else api.responseServerError(res, message);
    }
};

get.apiDoc = {
    summary: '取り込みフォルダーの自動監視の状況を取得',
    tags: ['recorded'],
    description:
        '取り込みフォルダー (config.importDirs) の監視設定、直近の走査の結果、フォルダーごとの状態 (アクセスできるか、変更通知で監視できているか、取り込み済み・ファイルなしの件数) を返す',
    responses: {
        200: {
            description: '取得しました',
            content: {
                'application/json': {
                    schema: {
                        $ref: '#/components/schemas/ImportWatchStatus',
                    },
                },
            },
        },
        404: {
            description: '機能が無効',
            content: {
                'application/json': {
                    schema: {
                        $ref: '#/components/schemas/Error',
                    },
                },
            },
        },
        default: {
            description: '予期しないエラー',
            content: {
                'application/json': {
                    schema: {
                        $ref: '#/components/schemas/Error',
                    },
                },
            },
        },
    },
};
