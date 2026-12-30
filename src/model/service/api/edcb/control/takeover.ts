import { Operation } from 'express-openapi';
import * as apid from '../../../../../../api';
import { resolveEdcbErrorStatus } from '../../../../api/edcb/EdcbApiErrors';
import IEdcbTakeoverModel from '../../../../api/edcb/IEdcbTakeoverModel';
import container from '../../../../ModelContainer';
import * as api from '../../../api';

const errorResponse = (description: string) => ({
    description,
    content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
});

export const post: Operation = async (req, res) => {
    try {
        const model = container.get<IEdcbTakeoverModel>('IEdcbTakeoverModel');
        const option = <apid.EdcbTakeoverOption>req.body;
        const result =
            option.direction === 'toEdcb'
                ? await model.takeoverToEdcb(option.reserveId)
                : await model.takeoverToEpgstation(option.reserveId);
        api.responseJSON(res, 200, result);
    } catch (err: unknown) {
        const message = api.getErrorMessage(err);
        const status = resolveEdcbErrorStatus(message);
        if (status === 400 || status === 403 || status === 404 || status === 409 || status === 502 || status === 503) {
            api.responseError(res, { code: status, message });
        } else {
            api.responseServerError(res, message);
        }
    }
};

post.apiDoc = {
    summary: '予約を EDCB と EPGStation のあいだで引き継ぐ',
    tags: ['edcb'],
    description:
        'toEpgstation: EDCB の予約を EPGStation の手動予約として取り込み、EDCB 側の予約を無効にする。toEdcb: EPGStation の予約 (番組を指定したもの) を EDCB の予約として追加し、EPGStation 側の予約を取り消す。どちらも引き継ぎ先を先に作り、成功してから元の予約を片づける。片づけに失敗したら引き継ぎ先を削除して元に戻し (RolledBack)、それにも失敗したら DuplicateRisk (同じ番組が両方に残る) を返す。結果は 200 で返し、takenOver / failure で判断する。edcb.allowControl が false のときは EDCB へ一切接続せず 403 で拒否する。toEpgstation には取り込みのための edcb.url (読み取り) も必要',
    requestBody: {
        required: true,
        content: { 'application/json': { schema: { $ref: '#/components/schemas/EdcbTakeoverOption' } } },
    },
    responses: {
        200: {
            description: '引き継ぎの結果 (takenOver が false なら failure に理由の種類)',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/EdcbTakeoverResult' } } },
        },
        400: errorResponse('値が不正・番組を指定していない予約は EDCB へ引き継げない'),
        403: errorResponse('edcb.allowControl が false (EDCB の操作を許可していない)'),
        404: errorResponse('指定した予約が見つからない'),
        502: errorResponse('EDCB との通信・応答に失敗'),
        503: errorResponse('EDCB 未設定 (edcb.ctrlUrl / edcb.url) または接続先が不正'),
        default: errorResponse('予期しないエラー'),
    },
};
