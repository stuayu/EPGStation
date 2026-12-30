import { Operation } from 'express-openapi';
import INewProgramApiModel from '../../../api/series/INewProgramApiModel';
import container from '../../../ModelContainer';
import * as api from '../../api';

export const get: Operation = async (_req, res) => {
    try {
        const model = container.get<INewProgramApiModel>('INewProgramApiModel');
        api.responseJSON(res, 200, await model.list());
    } catch (e) {
        api.responseServerError(res, api.getErrorMessage(e));
    }
};

get.apiDoc = {
    summary: '放送予定の新番組の候補',
    tags: ['series'],
    description:
        '番組表の番組名に新番組記号 [新] が付いたもの、または保存済みの初回放送 (しょぼいカレンダー) のものを、今から 7 日先までの範囲で作品ごとに 1 件にまとめて返す。' +
        '外部への問い合わせはしない。ルールは作らない (画面は keyword と channelId を検索画面へ渡して下書きを開く)。',
    responses: { 200: { description: '成功' }, default: { description: '失敗' } },
};
