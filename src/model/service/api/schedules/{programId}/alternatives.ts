import { Operation } from 'express-openapi';
import IProgramAlternativesApiModel from '../../../../api/schedule/IProgramAlternativesApiModel';
import container from '../../../../ModelContainer';
import * as api from '../../../api';

export const get: Operation = async (req, res) => {
    try {
        const programId = api.parseRequestParamInt(req.params.programId, 'programId');
        const result = await container
            .get<IProgramAlternativesApiModel>('IProgramAlternativesApiModel')
            .get(programId, (req.query.isHalfWidth as unknown) === true);
        api.responseJSON(res, 200, result);
    } catch (err: unknown) {
        api.responseServerError(res, api.getErrorMessage(err));
    }
};

get.apiDoc = {
    summary: '同時放送・遅れネットの局候補を取得',
    tags: ['schedules'],
    description:
        'ランキングと同じ同時放送に加え、同系列局・受信可能な NW 局の保存済み番組表から遅れネットを返す。保存済みシリーズと話数の一致を確実、番組名・説明・長さの一致を候補として分類する。対象番組の前後 8 日を局ごとに検索し、外部サービスへ問い合わせない。',
    parameters: [
        {
            $ref: '#/components/parameters/PathProgramId',
        },
        {
            $ref: '#/components/parameters/IsHalfWidth',
        },
    ],
    responses: {
        200: {
            description: '同時放送・遅れネットの局候補',
            content: {
                'application/json': {
                    schema: {
                        $ref: '#/components/schemas/ProgramAlternativesResponse',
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
