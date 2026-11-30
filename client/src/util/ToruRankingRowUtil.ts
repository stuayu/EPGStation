/**
 * トル数ランキングの 1 行を表示するための純粋関数 (ダッシュボードの人気番組・注目の番組で共通)。
 * 依存を持たない純粋な TS のみを置く (test/ut/client-toru-ranking-row-util.test.js で検証)。
 */

/** 行の表示に必要な番組の最小形 (apid.ScheduleProgramItem と互換) */
export interface RankingRowProgram {
    id: number;
    channelId: number;
    startAt: number;
    endAt: number;
}

/** 行の表示に必要なランキング項目の最小形 */
export interface RankingRowItem {
    program: RankingRowProgram;
    toru: { count: number } | null;
}

/** 番組 ID が同じ項目は 1 件にする (先に出た方を残す)。同名でも別番組 (別局) は残す */
export function dedupeRankingItems<T extends RankingRowItem>(items: T[]): T[] {
    const seen = new Set<number>();
    const result: T[] = [];
    for (const item of items) {
        if (seen.has(item.program.id)) continue;
        seen.add(item.program.id);
        result.push(item);
    }
    return result;
}

/**
 * 局名を解決する。局情報が引けない場合は NID / SID 表記にし、数字だけを出さない。
 * channelId は networkId * 100000 + serviceId で構成される
 * @param channelId 番組の放送局 ID
 * @param channelName 局一覧から引いた局名 (引けなければ undefined / null)
 */
export function resolveRankingChannelLabel(channelId: number, channelName: string | null | undefined): string {
    if (typeof channelName === 'string' && channelName.length > 0) return channelName;
    const networkId = Math.floor(channelId / 100000);
    const serviceId = channelId % 100000;
    return `不明な放送局 (NID ${networkId} / SID ${serviceId})`;
}

/** 放送中かどうか (開始以上・終了未満) */
export function isRankingProgramOnAir(program: RankingRowProgram, now: number): boolean {
    return program.startAt <= now && now < program.endAt;
}

/**
 * 日付の見出し。今日 / 明日 / 明後日 / それ以降は M/D (端末のローカル時刻で判定)
 * @param startAt 開始時刻 (ms)
 * @param now 現在時刻 (ms)
 */
export function formatRankingDayLabel(startAt: number, now: number): string {
    const start = new Date(startAt);
    const today = new Date(now);
    const startDay = Date.UTC(start.getFullYear(), start.getMonth(), start.getDate());
    const todayDay = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
    const diffDays = Math.round((startDay - todayDay) / 86_400_000);
    if (diffDays === 0) return '今日';
    if (diffDays === 1) return '明日';
    if (diffDays === 2) return '明後日';
    return `${start.getMonth() + 1}/${start.getDate()}`;
}

/**
 * 時刻の表示。「今日 17:00〜17:30」の形にする (時刻は 2 桁)
 * @param program 番組の開始・終了時刻
 * @param now 現在時刻 (ms)
 */
export function formatRankingTimeText(program: RankingRowProgram, now: number): string {
    const pad = (value: number): string => String(value).padStart(2, '0');
    const start = new Date(program.startAt);
    const end = new Date(program.endAt);
    const hhmm = (date: Date): string => `${pad(date.getHours())}:${pad(date.getMinutes())}`;
    return `${formatRankingDayLabel(program.startAt, now)} ${hhmm(start)}〜${hhmm(end)}`;
}

/**
 * トル数バーの比率 (0〜1)。一覧内の最大値を基準にする。
 * 未取得 (toru が null) や最大値が 0 の場合は null (バーを出さない)
 * @param count トル数 (未取得なら null)
 * @param maxCount 一覧内の最大トル数
 */
export function resolveToruBarRatio(count: number | null | undefined, maxCount: number): number | null {
    if (typeof count !== 'number' || !Number.isFinite(count) || count < 0) return null;
    if (!Number.isFinite(maxCount) || maxCount <= 0) return null;
    return Math.min(1, count / maxCount);
}

/** 一覧内の最大トル数 (未取得は除く)。全て未取得なら 0 */
export function maxToruCount(items: RankingRowItem[]): number {
    let max = 0;
    for (const item of items) {
        if (item.toru !== null && Number.isFinite(item.toru.count) && item.toru.count > max) max = item.toru.count;
    }
    return max;
}

/**
 * 放送中の番組の進捗 (0〜100)。放送中でなければ null。
 * 放送時間が 0 以下の番組は進捗を出さない (null)
 * @param program 番組の開始・終了時刻
 * @param now 現在時刻 (ms)
 */
export function resolveProgramProgressPercent(program: RankingRowProgram, now: number): number | null {
    if (!isRankingProgramOnAir(program, now)) return null;
    const duration = program.endAt - program.startAt;
    if (!Number.isFinite(duration) || duration <= 0) return null;
    return Math.min(100, Math.max(0, ((now - program.startAt) / duration) * 100));
}
