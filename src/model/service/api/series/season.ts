import { Operation } from 'express-openapi';
import ISeasonCalendarApiModel from '../../../api/series/ISeasonCalendarApiModel';
import container from '../../../ModelContainer';
import { SeasonName } from '../../../series/SeasonCalendar';
import * as api from '../../api';

export const get: Operation = async (req, res) => {
    try {
        const model = container.get<ISeasonCalendarApiModel>('ISeasonCalendarApiModel');
        const seasonYear = typeof req.query.seasonYear === 'undefined' ? undefined : Number(req.query.seasonYear);
        const seasonName =
            typeof req.query.seasonName === 'undefined' ? undefined : (req.query.seasonName as SeasonName);
        api.responseJSON(res, 200, await model.get(seasonYear, seasonName));
    } catch (e) {
        const message = api.getErrorMessage(e);
        if (message === 'SeriesLibraryFeatureIsDisabled') {
            api.responseError(res, { code: 404, message });
        } else if (message === 'SeasonParameterIsInvalid') {
            api.responseError(res, { code: 400, message });
        } else {
            api.responseServerError(res, message);
        }
    }
};

get.apiDoc = {
    summary: '今期番組のカレンダー',
    tags: ['series'],
    description:
        '指定のクール (省略時は今期) のシリーズを、保存済みの放送回から曜日・時刻・局ごとに並べて返す。外部への問い合わせはしない。' +
        '放送日は JST 05:00 区切り (05:00 より前は前日の 24〜28 時台)。局が特定できないものは unknownChannel に入る。',
    responses: { 200: { description: '成功' }, 400: { description: '不正な指定' }, default: { description: '失敗' } },
};
