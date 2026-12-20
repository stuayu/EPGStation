import { Operation } from 'express-openapi';
import IEdcbApiModel from '../../../api/edcb/IEdcbApiModel';
import container from '../../../ModelContainer';
import * as api from '../../api';

export const get: Operation = async (_req, res) => {
    try {
        const model = container.get<IEdcbApiModel>('IEdcbApiModel');
        api.responseJSON(res, 200, await model.getStatus());
    } catch (err: unknown) {
        const message = api.getErrorMessage(err);
        api.responseServerError(res, message);
    }
};

get.apiDoc = {
    summary: 'EDCB 連携の実効状態を取得',
    tags: ['edcb'],
    description:
        'EDCB 連携が設定されているか (edcb.url) と、予約の表示 (edcb.showReserves)・予約の取り込みの許可 (edcb.allowImport) の実効値を返す。設定は実行のたびに読み直す。edcb.url 未設定でも 200 で configured: false を返す',
    responses: {
        200: {
            description: 'EDCB 連携の実効状態',
            content: {
                'application/json': {
                    schema: {
                        $ref: '#/components/schemas/EdcbStatus',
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
