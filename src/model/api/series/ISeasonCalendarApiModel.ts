import * as apid from '../../../../api';
import type { SeasonName } from '../../series/SeasonCalendar';

export default interface ISeasonCalendarApiModel {
    /**
     * 今期番組のカレンダーを取得する。seasonYear / seasonName は両方指定するか、両方省略する (省略時は今期)。
     * 保存済みのシリーズ・放送回・録画だけを使い、外部への問い合わせはしない
     * @return Promise<apid.SeasonCalendar>
     * @throws Error('SeasonParameterIsInvalid') 片方だけ指定したとき
     */
    get(seasonYear?: number, seasonName?: SeasonName): Promise<apid.SeasonCalendar>;
}
