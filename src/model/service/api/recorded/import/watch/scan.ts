import { Operation } from 'express-openapi';
import IRecordedApiModel from '../../../../../api/recorded/IRecordedApiModel';
import container from '../../../../../ModelContainer';
import * as api from '../../../../api';

export const post: Operation = async (_req, res) => {
    const recordedApiModel = container.get<IRecordedApiModel>('IRecordedApiModel');
    try {
        api.responseJSON(res, 200, await recordedApiModel.scanImportWatch());
    } catch (err: unknown) {
        const message = api.getErrorMessage(err);
        if (message === 'ExternalFileImportFeatureIsDisabled')
            api.responseError(res, { code: 404, message: 'external file import feature is disabled' });
        else if (message.includes('ImportDirsAreNotConfigured'))
            api.responseError(res, { code: 400, message: 'import directories are not configured' });
        else api.responseServerError(res, message);
    }
};

post.apiDoc = {
    summary: '取り込みフォルダーを今すぐ再走査',
    tags: ['recorded'],
    description:
        '取り込みフォルダーを今すぐ 1 回走査し、新しいファイルの取り込みと、追跡中のファイルの状態の整理を行う。走査はバックグラウンドで行い、結果は /recorded/import/watch で確かめる。自動監視 (importWatch) が無効でも実行できる',
    responses: {
        200: {
            description: '受け付けました (すでに走査中のときは started が false)',
            content: {
                'application/json': {
                    schema: {
                        $ref: '#/components/schemas/ImportWatchScanResult',
                    },
                },
            },
        },
        400: {
            description: '取り込みフォルダーが設定されていない',
            content: {
                'application/json': {
                    schema: {
                        $ref: '#/components/schemas/Error',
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
