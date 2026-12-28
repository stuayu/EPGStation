import * as apid from '../../../api';

/**
 * ライブ視聴画面から予約する番組を選ぶ純粋関数 (Vue・API に依存しない)
 */

/**
 * 視聴中の放送の番組を選ぶ。
 * 番組の開始時刻 (ストリーム情報の startAt) が一致する番組を優先し、無ければ「今の時刻が放送時間内」の番組を使う。
 * 該当する番組が無いときは null (番組表が取れていない・時刻がずれている場合)
 * @param programs: apid.ScheduleProgramItem[] 視聴中の放送局の番組 (開始順)
 * @param startAt: apid.UnixtimeMS | null 視聴中の番組の開始時刻
 * @param now: apid.UnixtimeMS 現在時刻
 * @return apid.ScheduleProgramItem | null
 */
export function findAiringProgram(
    programs: apid.ScheduleProgramItem[],
    startAt: apid.UnixtimeMS | null,
    now: apid.UnixtimeMS,
): apid.ScheduleProgramItem | null {
    if (startAt !== null) {
        const sameStart = programs.find(program => program.startAt === startAt);
        if (typeof sameStart !== 'undefined') return sameStart;
    }
    const airing = programs.find(program => program.startAt <= now && now < program.endAt);
    return typeof airing === 'undefined' ? null : airing;
}

/**
 * 録画中の一覧から、指定の番組を録画しているものを選ぶ。録画が終わったもの・別の番組は対象外。
 * 録画中の一覧の取得結果は ProgramId で引く (録画の開始前は一覧に出ないので null)
 * @param records: apid.RecordedItem[] 録画中の番組
 * @param programId: apid.ProgramId 予約する番組
 * @return apid.RecordedId | null
 */
export function findRecordingIdOfProgram(records: apid.RecordedItem[], programId: apid.ProgramId): apid.RecordedId | null {
    const recording = records.find(record => record.isRecording === true && record.programId === programId);
    return typeof recording === 'undefined' ? null : recording.id;
}
