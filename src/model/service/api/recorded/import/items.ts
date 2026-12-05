import { Operation } from 'express-openapi';
import IRecordedApiModel, { ImportedItemsOption } from '../../../../api/recorded/IRecordedApiModel';
import container from '../../../../ModelContainer';
import * as api from '../../../api';

export const get: Operation = async (req, res) => {
    const recordedApiModel = container.get<IRecordedApiModel>('IRecordedApiModel');
    try {
        api.responseJSON(
            res,
            200,
            await recordedApiModel.getImportedItems(req.query as unknown as ImportedItemsOption),
        );
    } catch (err: unknown) {
        const message = api.getErrorMessage(err);
        if (message === 'ExternalFileImportFeatureIsDisabled')
            api.responseError(res, { code: 404, message: 'external file import feature is disabled' });
        else api.responseServerError(res, message);
    }
};

get.apiDoc = {
    summary: '取り込み済みの外部ファイルの一覧を取得',
    tags: ['recorded'],
    description:
        '取り込みフォルダーから登録した外部ファイル (register モード) の一覧を返す。ファイルなし・設定から外れたものを先に並べる。状態ごとの件数は絞り込みの影響を受けない',
    parameters: [
        {
            name: 'status',
            in: 'query',
            required: false,
            description: '状態で絞り込む。ok は正常なもの',
            schema: { type: 'string', enum: ['all', 'ok', 'missing', 'detached'] },
        },
        {
            name: 'dirName',
            in: 'query',
            required: false,
            description: '取り込みフォルダー名で絞り込む',
            schema: { type: 'string' },
        },
        {
            name: 'keyword',
            in: 'query',
            required: false,
            description: 'ファイル名・パスの部分一致',
            schema: { type: 'string' },
        },
        {
            name: 'limit',
            in: 'query',
            required: false,
            description: '最大件数 (1〜200、既定 50)',
            schema: { type: 'integer', minimum: 1, maximum: 200 },
        },
        {
            name: 'offset',
            in: 'query',
            required: false,
            description: '取得開始位置',
            schema: { type: 'integer', minimum: 0 },
        },
    ],
    responses: {
        200: {
            description: '取得しました',
            content: {
                'application/json': {
                    schema: {
                        $ref: '#/components/schemas/ImportedItems',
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
