import { Operation } from 'express-openapi';
import { resolveEdcbErrorStatus } from '../../../../api/edcb/EdcbApiErrors';
import IEdcbControlModel from '../../../../api/edcb/IEdcbControlModel';
import container from '../../../../ModelContainer';
import * as api from '../../../api';

const errorResponse = (description: string) => ({
    description,
    content: {
        'application/json': {
            schema: {
                $ref: '#/components/schemas/Error',
            },
        },
    },
});

export const get: Operation = async (_req, res) => {
    try {
        const model = container.get<IEdcbControlModel>('IEdcbControlModel');
        api.responseJSON(res, 200, await model.getActivity());
    } catch (err: unknown) {
        const message = api.getErrorMessage(err);
        const status = resolveEdcbErrorStatus(message);
        if (status === 403 || status === 502 || status === 503) {
            api.responseError(res, { code: status, message });
        } else {
            api.responseServerError(res, message);
        }
    }
};

get.apiDoc = {
    summary: 'EDCB の動作状況・通知・チューナーの状態を取得',
    tags: ['edcb'],
    description:
        'EDCB の動作状況 (通常 / 録画中 / EPG 取得中)、EDCB から受けた直近の通知 (録画の開始・終了、チューナーのオープン失敗などのメッセージ。新しい順)、起動中のチューナー (録画・EPG 取得をしている子プロセス) の状態 (ドロップ・スクランブル・信号レベル、今録画している予約) を返す。読み取り専用。edcb.allowControl が false のときは EDCB へ一切接続せず 403 で拒否する',
    responses: {
        200: {
            description: 'EDCB の動作状況',
            content: {
                'application/json': {
                    schema: {
                        $ref: '#/components/schemas/EdcbActivity',
                    },
                },
            },
        },
        403: errorResponse('edcb.allowControl が false (EDCB の操作を許可していない)'),
        502: errorResponse('EDCB との通信・応答に失敗'),
        503: errorResponse('EDCB 未設定 (edcb.ctrlUrl) または接続先が tcp:// 以外'),
        default: errorResponse('予期しないエラー'),
    },
};
