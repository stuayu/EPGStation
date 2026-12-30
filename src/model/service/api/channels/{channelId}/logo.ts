import { Operation } from 'express-openapi';
import { createHash } from 'crypto';
import IChannelApiModel, {
    ChannelLogoPreference,
    IChannelApiModelError,
} from '../../../../api/channel/IChannelApiModel';
import container from '../../../../ModelContainer';
import * as api from '../../../api';

export const get: Operation = async (req, res) => {
    try {
        const channelApiModel = container.get<IChannelApiModel>('IChannelApiModel');
        const prefer: ChannelLogoPreference = req.query?.prefer === 'bundled' ? 'bundled' : 'received';
        const result = await channelApiModel.getLogo(
            api.parseRequestParamInt(req.params.channelId, 'channelId'),
            prefer,
        );
        const etag = `"${createHash('sha256').update(result).digest('hex')}"`;
        res.setHeader('ETag', etag);
        res.setHeader('Cache-Control', 'private, max-age=3600, stale-while-revalidate=86400');
        const ifNoneMatch = req.headers['if-none-match'];
        if (
            typeof ifNoneMatch === 'string' &&
            ifNoneMatch.split(',').some(value => {
                const tag = value.trim();
                return tag === '*' || (tag.startsWith('W/') ? tag.slice(2) : tag) === etag;
            })
        ) {
            res.status(304);
            res.end();
            return;
        }
        res.setHeader('Content-Type', 'image/png');
        res.status(200);
        res.end(result);
    } catch (err: unknown) {
        res.setHeader('Cache-Control', 'no-store');
        if (api.getErrorMessage(err) === IChannelApiModelError.NOT_FOUND) {
            api.responseError(res, {
                code: 404,
                message: 'log file is not found',
            });
        } else {
            api.responseServerError(res, api.getErrorMessage(err));
        }
    }
};

get.apiDoc = {
    summary: '放送局ロゴ取得',
    tags: ['channels'],
    description: '放送局のロゴを取得する',
    parameters: [
        {
            $ref: '#/components/parameters/PathChannelId',
        },
        {
            in: 'query',
            name: 'prefer',
            required: false,
            description: '受信したロゴ (received, 既定) と同梱ロゴ (bundled) のどちらを優先するか',
            schema: { type: 'string', enum: ['received', 'bundled'] },
        },
    ],
    responses: {
        200: {
            description: '放送局のロゴを取得しました',
            content: {
                'image/png': {},
            },
        },
        404: {
            description: 'Not Found',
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
