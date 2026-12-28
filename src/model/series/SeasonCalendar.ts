/**
 * 今期番組のカレンダー (C4) の判定ロジック。DB や外部へ問い合わせず、保存済みの値だけで組み立てる純粋関数。
 *
 * - クールは 1・4・7・10 月で区切る (1〜3 月 WINTER / 4〜6 月 SPRING / 7〜9 月 SUMMER / 10〜12 月 AUTUMN)。
 *   年は WINTER も含めて放送月の年をそのまま使う (既存の SeriesMetadataFiller と同じ)
 * - 曜日と時刻は日本時間 (JST)。放送日は JST 05:00 で切り替える。05:00 より前の放送は
 *   前日の曜日の「24〜28 時台」として並べる (例: 日曜 0:30 → 土曜 24:30)。29 時台は 05:00 から
 *   翌日の曜日に入るため、表示上は出ない
 * - 放送の代表は「初回放送 (first / unknown)」のうち最も多い (局・曜日・時刻) の組。初回が無ければ
 *   再放送・遅れ放送を含めて選ぶ。同数なら新しい放送を取る
 * - 局が保存済みの局一覧 (EPGStation の channels) に無いものは、曜日があっても「局不明」にまとめる。
 *   局名の近さで別の局へ寄せない
 */

export type SeasonName = 'WINTER' | 'SPRING' | 'SUMMER' | 'AUTUMN';

// 0 = 月曜 ... 6 = 日曜
export type CalendarWeekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export const CALENDAR_WEEKDAYS: readonly CalendarWeekday[] = [0, 1, 2, 3, 4, 5, 6];

const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
// 放送日の切り替え時刻 (JST)。この時刻より前の放送は前日の 24 時台以降として扱う
export const CALENDAR_DAY_BOUNDARY_HOUR = 5;

export interface SeasonRef {
    seasonYear: number;
    seasonName: SeasonName;
}

export interface BroadcastSlot {
    weekday: CalendarWeekday;
    // 24 時間制の表示 (05:00 〜 28:59)。例: '25:30'
    timeLabel: string;
}

const pad2 = (n: number): string => String(n).padStart(2, '0');

/**
 * 指定時刻を含むクールを返す (JST の月で判定)
 */
export function seasonOf(nowMs: number): SeasonRef {
    const jst = new Date(nowMs + JST_OFFSET_MS);
    const month = jst.getUTCMonth() + 1;
    const seasonYear = jst.getUTCFullYear();
    if (month <= 3) return { seasonYear, seasonName: 'WINTER' };
    if (month <= 6) return { seasonYear, seasonName: 'SPRING' };
    if (month <= 9) return { seasonYear, seasonName: 'SUMMER' };
    return { seasonYear, seasonName: 'AUTUMN' };
}

/**
 * 放送開始時刻 (ms) を、JST の放送日 (曜日) と 24 時間制の表示時刻へ変換する
 */
export function broadcastSlot(startAt: number): BroadcastSlot {
    // 放送日は JST 05:00 区切り。5 時間戻してから JST の日付を取る
    const dayDate = new Date(startAt + JST_OFFSET_MS - CALENDAR_DAY_BOUNDARY_HOUR * HOUR_MS);
    // getUTCDay は 0 = 日曜。月曜始まりへ直す
    const weekday = ((dayDate.getUTCDay() + 6) % 7) as CalendarWeekday;
    const jst = new Date(startAt + JST_OFFSET_MS);
    const hour = jst.getUTCHours();
    const displayHour = hour < CALENDAR_DAY_BOUNDARY_HOUR ? hour + 24 : hour;
    return { weekday, timeLabel: `${pad2(displayHour)}:${pad2(jst.getUTCMinutes())}` };
}

export interface SeasonCalendarSeriesInput {
    seriesId: number;
    title: string;
    titleKana: string | null;
    recordedCount: number;
    missingEpisodeCount: number;
    hasImage: boolean;
}

export interface SeasonCalendarBroadcastInput {
    seriesId: number;
    channelId: number;
    startAt: number;
    airType: string;
}

export interface SeasonCalendarEntry {
    seriesId: number;
    title: string;
    weekday: CalendarWeekday | null;
    timeLabel: string | null;
    // 代表の放送局。局が特定できない場合は null (局不明)
    channelId: number | null;
    channelName: string | null;
    recordedCount: number;
    missingEpisodeCount: number;
    hasImage: boolean;
}

export interface SeasonCalendarDay {
    weekday: CalendarWeekday;
    entries: SeasonCalendarEntry[];
}

export interface SeasonCalendarResult {
    // 月曜から日曜までの 7 件 (放送が無い曜日も空配列で入る)
    days: SeasonCalendarDay[];
    // 放送局が特定できない・放送予定が無いシリーズ
    unknownChannel: SeasonCalendarEntry[];
}

interface PrimaryBroadcast {
    channelId: number;
    weekday: CalendarWeekday;
    timeLabel: string;
    startAt: number;
}

/**
 * シリーズの代表の放送を選ぶ。初回放送 (first / unknown) を優先し、無ければ全件から選ぶ。
 * 同じ (局・曜日・時刻) の組の件数が最も多いものを採り、同数なら新しい放送を採る
 */
export function pickPrimaryBroadcast(broadcasts: SeasonCalendarBroadcastInput[]): PrimaryBroadcast | null {
    if (broadcasts.length === 0) return null;
    const firstRuns = broadcasts.filter(x => x.airType === 'first' || x.airType === 'unknown');
    const pool = firstRuns.length > 0 ? firstRuns : broadcasts;
    const groups = new Map<string, { count: number; latest: PrimaryBroadcast }>();
    for (const b of pool) {
        const slot = broadcastSlot(b.startAt);
        const key = `${b.channelId}|${slot.weekday}|${slot.timeLabel}`;
        const current = groups.get(key);
        const candidate: PrimaryBroadcast = {
            channelId: b.channelId,
            weekday: slot.weekday,
            timeLabel: slot.timeLabel,
            startAt: b.startAt,
        };
        if (!current) {
            groups.set(key, { count: 1, latest: candidate });
            continue;
        }
        current.count += 1;
        if (b.startAt > current.latest.startAt) current.latest = candidate;
    }
    let best: { count: number; latest: PrimaryBroadcast } | null = null;
    for (const group of groups.values()) {
        if (
            best === null ||
            group.count > best.count ||
            (group.count === best.count && group.latest.startAt > best.latest.startAt)
        ) {
            best = group;
        }
    }
    return best?.latest ?? null;
}

const compareEntries = (a: SeasonCalendarEntry, b: SeasonCalendarEntry): number => {
    const ta = a.timeLabel ?? '';
    const tb = b.timeLabel ?? '';
    if (ta !== tb) return ta < tb ? -1 : 1;
    return a.title.localeCompare(b.title, 'ja');
};

/**
 * 今期のシリーズを曜日ごとに並べる。局の名前が引けないもの・放送予定が無いものは unknownChannel へ入れる
 * @param series 今期のシリーズ (録画数・欠番数・画像の有無は呼び出し側で求めておく)
 * @param broadcasts 保存済みの放送回 (シリーズ ID で引けるもの)
 * @param channelNames 放送局 ID → 放送局名 (保存済みの局一覧にある局だけ)
 */
export function buildSeasonCalendar(
    series: SeasonCalendarSeriesInput[],
    broadcasts: SeasonCalendarBroadcastInput[],
    channelNames: ReadonlyMap<number, string>,
): SeasonCalendarResult {
    const bySeries = new Map<number, SeasonCalendarBroadcastInput[]>();
    for (const b of broadcasts) {
        const list = bySeries.get(b.seriesId) ?? [];
        list.push(b);
        bySeries.set(b.seriesId, list);
    }

    const days: SeasonCalendarDay[] = CALENDAR_WEEKDAYS.map(weekday => ({ weekday, entries: [] }));
    const unknownChannel: SeasonCalendarEntry[] = [];

    for (const s of series) {
        const primary = pickPrimaryBroadcast(bySeries.get(s.seriesId) ?? []);
        const channelName = primary === null ? undefined : channelNames.get(primary.channelId);
        const entry: SeasonCalendarEntry = {
            seriesId: s.seriesId,
            title: s.title,
            weekday: primary?.weekday ?? null,
            timeLabel: primary?.timeLabel ?? null,
            // 局名が引けないときは局 ID も出さない (局不明として扱う)
            channelId: channelName === undefined || channelName === '' ? null : (primary?.channelId ?? null),
            channelName: channelName ?? null,
            recordedCount: s.recordedCount,
            missingEpisodeCount: s.missingEpisodeCount,
            hasImage: s.hasImage,
        };
        if (primary === null || channelName === undefined || channelName === '') {
            unknownChannel.push(entry);
        } else {
            days[primary.weekday].entries.push(entry);
        }
    }

    for (const day of days) day.entries.sort(compareEntries);
    unknownChannel.sort((a, b) => a.title.localeCompare(b.title, 'ja'));
    return { days, unknownChannel };
}
