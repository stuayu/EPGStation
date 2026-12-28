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
    summary: '同時放送の局の候補を取得',
    tags: ['schedules'],
    description:
        '番組名・説明・詳細・ジャンル1・開始・終了が一致する他局の番組を返す (ランキングの同時放送と同じ判定)。2 局以上そろったときだけ返し、説明が空の番組は対象外。番組表に無い番組 (録画済みなど) は空を返す。',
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
            description: '同時放送の候補 (2 局以上のときだけ)',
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
