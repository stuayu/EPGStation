import { Operation } from 'express-openapi';
import { GetRecordedOption } from '../../../../api';
import IRecordedApiModel from '../../api/recorded/IRecordedApiModel';
import container from '../../ModelContainer';
import * as api from '../api';

export const get: Operation = async (req, res) => {
    const recordedApiModel = container.get<IRecordedApiModel>('IRecordedApiModel');

    try {
        const option: GetRecordedOption = {
            isHalfWidth: req.query.isHalfWidth as any as boolean,
        };
        if (typeof req.query.offset !== 'undefined') {
            option.offset = parseInt(req.query.offset as any, 10);
        }
        if (typeof req.query.limit !== 'undefined') {
            option.limit = parseInt(req.query.limit as any, 10);
        }
        if (typeof req.query.isReverse !== 'undefined') {
            option.isReverse = req.query.isReverse as any;
        }
        if (req.query.sortBy === 'toruCount') {
            option.sortBy = 'toruCount';
        }
        if (typeof req.query.ruleId !== 'undefined') {
            option.ruleId = parseInt(req.query.ruleId as any, 10);
        }
        if (typeof req.query.channelId !== 'undefined') {
            option.channelId = parseInt(req.query.channelId as any, 10);
        }
        if (typeof req.query.genre !== 'undefined') {
            option.genre = parseInt(req.query.genre as any, 10);
        }
        if (typeof req.query.keyword === 'string') {
            option.keyword = req.query.keyword;
        }
        if (typeof req.query.hasOriginalFile !== 'undefined') {
            option.hasOriginalFile = req.query.hasOriginalFile as any;
        }
        if (typeof req.query.tagId !== 'undefined') {
            option.tagId = parseInt(req.query.tagId as any, 10);
        }
        if (typeof req.query.unwatched !== 'undefined') {
            option.unwatched = req.query.unwatched as any as boolean;
        }
        if (typeof req.query.weekdays !== 'undefined') {
            option.weekdays = parseInt(req.query.weekdays as any, 10);
        }

        api.responseJSON(res, 200, await recordedApiModel.gets(option));
    } catch (err: unknown) {
        api.responseServerError(res, api.getErrorMessage(err));
    }
};

get.apiDoc = {
    summary: '録画情報取得',
    tags: ['recorded'],
    description: '録画情報を取得する',
    parameters: [
        {
            $ref: '#/components/parameters/IsHalfWidth',
        },
        {
            $ref: '#/components/parameters/Offset',
        },
        {
            $ref: '#/components/parameters/Limit',
        },
        {
            $ref: '#/components/parameters/IsReverse',
        },
        {
            name: 'sortBy',
            in: 'query',
            required: false,
            schema: { type: 'string', enum: ['toruCount'] },
            description: '録画時点のトル数降順。未取得値は末尾、同数は録画日時・IDの降順',
        },
        {
            $ref: '#/components/parameters/QueryRuleId',
        },
        {
            $ref: '#/components/parameters/QueryChannelId',
        },
        {
            $ref: '#/components/parameters/QueryProgramGenre',
        },
        {
            $ref: '#/components/parameters/QueryKeyword',
        },
        {
            $ref: '#/components/parameters/QueryHasOriginalFile',
        },
        {
            $ref: '#/components/parameters/QueryRecordedTagId',
        },
        {
            $ref: '#/components/parameters/QueryUnwatched',
        },
        {
            $ref: '#/components/parameters/QueryWeekdays',
        },
    ],
    responses: {
        200: {
            description: '録画情報を取得しました',
            content: {
                'application/json': {
                    schema: {
                        $ref: '#/components/schemas/Records',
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

export const post: Operation = async (req, res) => {
    const recordedApiModel = container.get<IRecordedApiModel>('IRecordedApiModel');

    try {
        api.responseJSON(res, 201, {
            recordedId: await recordedApiModel.createNewRecorded(req.body),
        });
    } catch (err: unknown) {
        api.responseServerError(res, api.getErrorMessage(err));
    }
};

post.apiDoc = {
    summary: '録画番組情報の新規作成',
    tags: ['recorded'],
    description: '録画番組情報を新規作成する',
    requestBody: {
        content: {
            'application/json': {
                schema: {
                    $ref: '#/components/schemas/CreateNewRecordedOption',
                },
            },
        },
        required: true,
    },
    responses: {
        201: {
            description: '録画番組情報の新規作成に成功した',
            content: {
                'application/json': {
                    schema: {
                        $ref: '#/components/schemas/CreatedNewRecorded',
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
