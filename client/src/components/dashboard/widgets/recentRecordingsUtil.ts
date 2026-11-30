import type * as apid from '../../../../../api';
import type { RecentRecordingsSettings } from './widgetSettings';

/**
 * 録画済み一覧をジャンルと放送局で絞る。
 * API のページ上限を使わないダッシュボード共有データにも同じ判定を適用する。
 * @param records 取得済み録画
 * @param settings ウィジェット設定
 * @return 条件に一致した録画
 */
export function filterRecentRecordings(records: apid.RecordedItem[], settings: RecentRecordingsSettings): apid.RecordedItem[] {
    return records.filter(record => {
        const matchesGenre = settings.genre < 0 || record.genre1 === settings.genre || record.genre2 === settings.genre || record.genre3 === settings.genre;
        const matchesChannel = settings.channelId <= 0 || record.channelId === settings.channelId;
        return matchesGenre && matchesChannel;
    });
}

/**
 * 取得済み一覧に設定件数を適用する。
 * @param records 条件一致済み録画
 * @param limit 最大表示件数
 * @return 表示対象
 */
export function limitRecentRecordings<T>(records: T[], limit: number): T[] {
    return records.slice(0, limit);
}
