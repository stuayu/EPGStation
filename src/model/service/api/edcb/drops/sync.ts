import { Operation } from 'express-openapi';
import { resolveEdcbErrorStatus } from '../../../../api/edcb/EdcbApiErrors';
import IEdcbApiModel from '../../../../api/edcb/IEdcbApiModel';
import container from '../../../../ModelContainer';
import * as api from '../../../api';

export const post: Operation = async (_req, res) => {
    try {
        const model = container.get<IEdcbApiModel>('IEdcbApiModel');
        api.responseJSON(res, 200, await model.syncDrops());
    } catch (err: unknown) {
        const message = api.getErrorMessage(err);
        const status = resolveEdcbErrorStatus(message);
        if (status === 503) {
            api.responseError(res, { code: 503, message });
        } else if (status === 502) {
            api.responseError(res, { code: 502, message });
        } else {
            api.responseServerError(res, message);
        }
    }
};

post.apiDoc = {
    summary: 'EDCB のドロップ情報をドロップログとして保存',
    tags: ['edcb'],
    description:
        '対応づけ予定 (ファイル名ベース) を実行時に取得し直して保存する。ドロップログの出力先ディレクトリに edcb-{recordedId}.log を作り、DropLogFile (errorCnt=0, dropCnt=drops, scramblingCnt=scrambles) を挿入して録画の dropLogFileId に紐づける。dropLogFileId が既にある録画は上書きせずスキップし、途中で失敗したものは作ったファイルと行を戻す。1 件の失敗で残りを止めず、録画 ID ごとに成否と理由を返す',
    responses: {
        200: {
            description: '録画 ID ごとの保存結果',
            content: {
                'application/json': {
                    schema: {
                        $ref: '#/components/schemas/EdcbDropSyncResult',
                    },
                },
            },
        },
        502: {
            description: 'EDCB との通信・応答パースに失敗',
            content: {
                'application/json': {
                    schema: {
                        $ref: '#/components/schemas/Error',
                    },
                },
            },
        },
        503: {
            description: 'EDCB 未設定 (edcb.url) または URL が http/https 以外',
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
