import { Operation } from 'express-openapi';
import ISeriesCommentRepairApiModel from '../../../../api/series/ISeriesCommentRepairApiModel';
import { commentRepairErrorStatus } from '../../../../api/series/SeriesCommentRepairErrors';
import container from '../../../../ModelContainer';
import * as api from '../../../api';

export const post: Operation = async (req, res) => {
    try {
        const model = container.get<ISeriesCommentRepairApiModel>('ISeriesCommentRepairApiModel');
        await model.assertAdmin(req.headers.cookie);
        await model.cancel();
        api.responseJSON(res, 200, { code: 200 });
    } catch (e) {
        const message = api.getErrorMessage(e);
        const code = commentRepairErrorStatus(message);
        if (code === null) api.responseServerError(res, message);
        else api.responseError(res, { code, message });
    }
};

post.apiDoc = {
    summary: '放送回コメントの修復を中断',
    tags: ['series'],
    description:
        '実行中の修復を中断する。処理中の作品は適用せず、完了した作品の位置を保存するので、続きは POST /api/series/comment-repair で再開できる。' +
        '実行中でなければ何もしない。システム管理者だけが呼べる (認証有効時)',
    responses: {
        200: { description: '成功' },
        401: { description: '未ログイン (認証有効時)' },
        403: { description: '管理者ではない (認証有効時)' },
        404: { description: '機能が無効' },
        default: { description: '失敗' },
    },
};
