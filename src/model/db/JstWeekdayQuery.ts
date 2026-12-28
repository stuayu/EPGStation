/**
 * 曜日の絞り込み用の SQL 式 (日本時間)。ProgramDB.setMinuteTimesQuery と同じ計算を、録画一覧の startAt に使う。
 * 曜日の番号は 0 (日) 〜 6 (土)。曜日の指定はルールの week と同じビット (日=1, 月=2, ... 土=64) で受ける。
 */

const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_BIT_COUNT = 7;

/**
 * 曜日のビットマスクを曜日番号の配列にする
 * @param mask: number 曜日のビット (日=1 ... 土=64)
 * @return number[] 選ばれた曜日番号 (0=日 〜 6=土)
 */
export function weekdayNumbersFromMask(mask: number): number[] {
    const numbers: number[] = [];
    for (let weekday = 0; weekday < WEEK_BIT_COUNT; weekday++) {
        if ((mask & (1 << weekday)) !== 0) numbers.push(weekday);
    }
    return numbers;
}

/**
 * 開始時刻 (ms) の日本時間の曜日番号 (0=日) を返す SQL 式を作る
 * @param databaseType: string TypeORM の driver 種別 (better-sqlite3 / mysql / postgres)
 * @param column: string 開始時刻の列 (例: recorded.startAt)
 * @return string
 */
export function jstWeekdaySql(databaseType: string, column: string): string {
    switch (databaseType) {
        case 'better-sqlite3':
            return `CAST(strftime('%w', datetime(${column} / 1000, 'unixepoch', '+9 hours')) AS INTEGER)`;
        case 'mysql':
            // 1970-01-01 は木曜 (4)。DIV は整数除算
            return `MOD(((${column} + ${JST_OFFSET_MS}) DIV ${DAY_MS}) + 4, 7)`;
        case 'postgres':
            // PostgreSQL の整数同士の割り算は切り捨て (開始時刻は正の値のみ)
            return `MOD(((${column} + ${JST_OFFSET_MS}) / ${DAY_MS}) + 4, 7)`;
        default:
            throw new Error('UnsupportedDatabaseType');
    }
}
