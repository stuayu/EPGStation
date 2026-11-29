import fs from 'fs';
import { Operation } from 'express-openapi';
import * as apid from '../../../../api';
import ICaptureApiModel from '../../api/capture/ICaptureApiModel';
import IAuthModel from '../../auth/IAuthModel';
import { getRequestUserId } from '../../auth/RequestUser';
import { CAPTURE_MAX_BYTES } from '../../capture/CaptureImageInspector';
import { resolveCaptureHttpError } from '../../capture/CaptureErrorUtil';
import container from '../../ModelContainer';
import * as api from '../api';

const getModel = () => container.get<ICaptureApiModel>('ICaptureApiModel');

const handleError = (res: any, err: unknown): void => {
    const message = api.getErrorMessage(err);
    const httpError = resolveCaptureHttpError(message);
    if (httpError !== null) {
        api.responseError(res, httpError);
    } else {
        api.responseServerError(res, message);
    }
};

export const get: Operation = async (req, res) => {
    try {
        const userId = await getRequestUserId(req, container.get<IAuthModel>('IAuthModel'));
        const option = req.query as unknown as apid.CaptureListOption;
        api.responseJSON(res, 200, await getModel().search(userId, option));
    } catch (err: unknown) {
        handleError(res, err);
    }
};

get.apiDoc = {
    summary: 'キャプチャライブラリの検索',
    tags: ['captures'],
    description:
        'ログインユーザーのキャプチャを検索する。文字列の条件は部分一致 (xxxExact は完全一致)。日時は UNIX ms。並び順は撮影日時・放送日時・再生位置',
    parameters: [
        { name: 'title', in: 'query', schema: { type: 'string' } },
        { name: 'titleExact', in: 'query', schema: { type: 'string' } },
        { name: 'seriesTitle', in: 'query', schema: { type: 'string' } },
        { name: 'seriesTitleExact', in: 'query', schema: { type: 'string' } },
        { name: 'episodeNumber', in: 'query', schema: { type: 'integer' } },
        { name: 'channelName', in: 'query', schema: { type: 'string' } },
        { name: 'captionText', in: 'query', schema: { type: 'string' } },
        { name: 'tag', in: 'query', schema: { type: 'string' } },
        { name: 'favorite', in: 'query', schema: { type: 'boolean' } },
        { name: 'capturedFrom', in: 'query', schema: { type: 'integer' } },
        { name: 'capturedTo', in: 'query', schema: { type: 'integer' } },
        { name: 'broadcastFrom', in: 'query', schema: { type: 'integer' } },
        { name: 'broadcastTo', in: 'query', schema: { type: 'integer' } },
        {
            name: 'sort',
            in: 'query',
            schema: { type: 'string', enum: ['capturedAt', 'broadcastAt', 'playbackPosition'], default: 'capturedAt' },
        },
        { name: 'order', in: 'query', schema: { type: 'string', enum: ['asc', 'desc'], default: 'desc' } },
        { name: 'offset', in: 'query', schema: { type: 'integer', minimum: 0, default: 0 } },
        { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 50 } },
    ],
    responses: {
        200: {
            description: '検索結果',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/CaptureListResult' } } },
        },
        default: {
            description: '予期しないエラー',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
        },
    },
};

export const post: Operation = async (req, res) => {
    const file = req.file;
    try {
        if (typeof file === 'undefined') {
            api.responseError(res, { code: 400, message: 'file is required' });

            return;
        }
        // 上限超過は中身を読む前に弾く (保存はしない)
        const stat = await fs.promises.stat(file.path);
        if (stat.size > CAPTURE_MAX_BYTES) {
            api.responseError(res, { code: 413, message: 'capture image is too large' });

            return;
        }
        const bytes = new Uint8Array(await fs.promises.readFile(file.path));
        const userId = await getRequestUserId(req, container.get<IAuthModel>('IAuthModel'));
        const captionText = typeof req.body?.captionText === 'string' ? req.body.captionText : null;
        const result = await getModel().upload(userId, bytes, { captionText });
        api.responseJSON(res, result.isNew ? 201 : 200, result);
    } catch (err: unknown) {
        handleError(res, err);
    } finally {
        // アップロードの一時ファイルは成否に関わらず消す
        if (typeof file !== 'undefined') await fs.promises.rm(file.path, { force: true }).catch(() => undefined);
    }
};

post.apiDoc = {
    summary: '画像をキャプチャライブラリへ登録する',
    tags: ['captures'],
    description:
        'JPEG / PNG を登録する (拡張子ではなくマジックバイトで判定。上限 20MiB)。EXIF (KonomiTV 互換 / EPGS1) があれば撮影情報を読む。' +
        '同じ画像 (sha256) が登録済みなら既存を返す (201 ではなく 200、isNew=false)。別の利用者の画像と一致した場合は 409',
    requestBody: {
        content: {
            'multipart/form-data': {
                schema: { $ref: '#/components/schemas/CaptureUploadOption' },
            },
        },
        required: true,
    },
    responses: {
        200: {
            description: '同じ画像が登録済み',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/CaptureUploadResult' } } },
        },
        201: {
            description: '登録した',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/CaptureUploadResult' } } },
        },
        400: { description: 'file が無い、または字幕テキストが長すぎる' },
        409: { description: '別の利用者が登録済みの同じ画像' },
        413: { description: '画像が 20MiB を超える' },
        415: { description: 'JPEG / PNG ではない' },
        default: {
            description: '予期しないエラー',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
        },
    },
};
