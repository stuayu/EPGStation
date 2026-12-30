import { Operation } from 'express-openapi';
import { resolveEdcbErrorStatus } from '../../../../api/edcb/EdcbApiErrors';
import IEdcbControlModel from '../../../../api/edcb/IEdcbControlModel';
import container from '../../../../ModelContainer';
import * as api from '../../../api';

const errorResponse = (description: string) => ({
    description,
    content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
});

export const get: Operation = async (req, res) => {
    try {
        const model = container.get<IEdcbControlModel>('IEdcbControlModel');
        const hours = typeof req.query.hours === 'undefined' ? undefined : Number(req.query.hours);
        const channelId = typeof req.query.channelId === 'undefined' ? undefined : Number(req.query.channelId);
        api.responseJSON(res, 200, await model.getEpgDiff({ hours, channelId }));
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
    summary: 'EDCB と EPGStation の番組表の差を検証',
    tags: ['edcb'],
    description:
        '現在から hours 時間先までに始まる番組を、局ごとに EDCB (CtrlCmd の EnumPgInfoEx) と EPGStation の番組表でイベント ID と開始時刻 (差 5 分以内) で突き合わせ、片方にしかない番組を返す。EDCB の負荷を抑えるため、局を 10 局ずつ順に問い合わせ、一度に比べるのは最大 40 局 (channelId で 1 局だけ指定もできる)。読み取り専用。edcb.allowControl が false のときは EDCB へ一切接続せず 403 で拒否する',
    parameters: [
        { name: 'hours', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: 12 } },
        { name: 'channelId', in: 'query', required: false, schema: { type: 'integer', minimum: 0 } },
    ],
    responses: {
        200: {
            description: '番組表の差',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/EdcbEpgDiff' } } },
        },
        403: errorResponse('edcb.allowControl が false (EDCB の操作を許可していない)'),
        502: errorResponse('EDCB との通信・応答に失敗'),
        503: errorResponse('EDCB 未設定 (edcb.ctrlUrl) または接続先が tcp:// 以外'),
        default: errorResponse('予期しないエラー'),
    },
};
