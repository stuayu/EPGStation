import type * as apid from '../../../api';

/**
 * EDCB のチューナー別の予約の時間割 (表示のみ)。純関数のみ。
 * 型は api.d.ts の EdcbTunerTimeline / EdcbTunerTimelineTuner / EdcbTunerTimelineReserve と一致させる。
 */

const HOUR_MS = 3600000;

/**
 * チューナー名からグループ名を作る。先頭の BonDriver_ と末尾の .dll を除いた名
 * (例: BonDriver_NetworkProxy_00_Fukushima.dll → NetworkProxy_00_Fukushima)。
 * 接頭辞・拡張子のどちらが無くても残りの部分をそのまま使う
 * @param name: string BonDriver 名
 * @return string
 */
const edcbTunerGroupName = (name: string): string => {
    let base = name;
    if (base.length > 4 && base.slice(-4).toLowerCase() === '.dll') base = base.slice(0, -4);
    if (base.length > 10 && base.slice(0, 10).toLowerCase() === 'bondriver_') base = base.slice(10);

    return base;
};

/**
 * チューナーを BonDriver 名ごとにまとめる。グループは名前の昇順。各グループの
 * tuners は元の順。reserveCount は範囲内の予約の合計、problemCount は overlapMode
 * が 1 (一部のみ録画) か 2 (録画不可) の予約数
 * @param tuners: readonly apid.EdcbTunerTimelineTuner[]
 * @return 名前昇順のグループ
 */
export const groupEdcbTuners = (
    tuners: readonly apid.EdcbTunerTimelineTuner[],
): {
    name: string;
    tuners: apid.EdcbTunerTimelineTuner[];
    total: number;
    inUseCount: number;
    reserveCount: number;
    problemCount: number;
}[] => {
    const groups = new Map<string, { tuners: apid.EdcbTunerTimelineTuner[]; total: number; inUseCount: number; reserveCount: number; problemCount: number }>();

    for (const tuner of tuners) {
        const name = edcbTunerGroupName(tuner.name);
        let group = groups.get(name);
        if (group === undefined) {
            group = { tuners: [], total: 0, inUseCount: 0, reserveCount: 0, problemCount: 0 };
            groups.set(name, group);
        }
        group.tuners.push(tuner);
        group.total += 1;
        if (tuner.inUse === true) group.inUseCount += 1;
        group.reserveCount += tuner.reserves.length;
        for (const reserve of tuner.reserves) {
            if (reserve.overlapMode === 1 || reserve.overlapMode === 2) group.problemCount += 1;
        }
    }

    return [...groups.entries()]
        .map(([name, group]) => ({ name, ...group }))
        .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
};

/**
 * チューナーの予約を、範囲 [now, now + hours 時間] に対する横位置のバーにする。
 * 範囲外へはみ出す分は切り詰め、完全に範囲外の予約は除く。バーの幅は最低 0.8%。
 * kind は enabled が false なら disabled が優先し、次に overlapMode 1 = partial、2 = conflict、
 * それ以外は normal
 * @param tuner: apid.EdcbTunerTimelineTuner
 * @param now: number 範囲の左端 unix ミリ秒
 * @param hours: number 範囲の長さ (時間)
 * @return 左から順に並べた欄の配列 (入力順のまま)
 */
export const buildEdcbTimelineBars = (
    tuner: apid.EdcbTunerTimelineTuner,
    now: number,
    hours: number,
): {
    reserveId: number;
    title: string;
    stationName: string;
    startAt: number;
    endAt: number;
    leftPercent: number;
    widthPercent: number;
    kind: 'normal' | 'partial' | 'conflict' | 'disabled';
}[] => {
    const rangeEnd = now + hours * HOUR_MS;
    const span = rangeEnd - now;
    if (span <= 0) return [];

    const bars: {
        reserveId: number;
        title: string;
        stationName: string;
        startAt: number;
        endAt: number;
        leftPercent: number;
        widthPercent: number;
        kind: 'normal' | 'partial' | 'conflict' | 'disabled';
    }[] = [];

    for (const reserve of tuner.reserves) {
        const clippedStart = Math.max(reserve.startAt, now);
        const clippedEnd = Math.min(reserve.endAt, rangeEnd);
        if (clippedEnd <= clippedStart) continue; // 範囲外

        const kind: 'normal' | 'partial' | 'conflict' | 'disabled' =
            reserve.enabled === false ? 'disabled' : reserve.overlapMode === 1 ? 'partial' : reserve.overlapMode === 2 ? 'conflict' : 'normal';

        bars.push({
            reserveId: reserve.reserveId,
            title: reserve.title,
            stationName: reserve.stationName,
            startAt: reserve.startAt,
            endAt: reserve.endAt,
            leftPercent: ((clippedStart - now) / span) * 100,
            widthPercent: Math.max(((clippedEnd - clippedStart) / span) * 100, 0.8),
            kind,
        });
    }

    return bars;
};

/**
 * 時間軸の目盛。範囲内の「毎時 0 分」(ローカル時刻) を、刻みは hours が 12 以下なら
 * 1 時間ごと、24 以下なら 3 時間ごと、それより大きければ 6 時間ごとに返す
 * @param now: number 範囲の左端 unix ミリ秒
 * @param hours: number 範囲の長さ (時間)
 * @return leftPercent と HH:00 のラベル (左から順)
 */
export const buildEdcbTimelineTicks = (
    now: number,
    hours: number,
): { leftPercent: number; label: string }[] => {
    const rangeEnd = now + hours * HOUR_MS;
    const span = rangeEnd - now;
    if (span <= 0) return [];

    const stepHours = hours <= 12 ? 1 : hours <= 24 ? 3 : 6;
    const pad = (value: number): string => String(value).padStart(2, '0');

    // 範囲内の最初の「毎時 0 分」(ローカル時刻) から刻む
    const first = new Date(now);
    first.setMinutes(0, 0, 0);
    if (first.getTime() < now) first.setHours(first.getHours() + 1);

    const ticks: { leftPercent: number; label: string }[] = [];
    let cursor = first;
    for (;;) {
        const time = cursor.getTime();
        if (time > rangeEnd) break;
        ticks.push({
            leftPercent: ((time - now) / span) * 100,
            label: `${pad(cursor.getHours())}:00`,
        });
        cursor = new Date(time);
        cursor.setHours(cursor.getHours() + stepHours);
    }

    return ticks;
};

/**
 * バーのツールチップ用の 1 行文字列。例: 12/09 20:00〜21:30 番組名 (局名)。
 * 局名が空なら括弧を付けない
 * @param bar: startAt / endAt / title / stationName を持つ予約
 * @return string
 */
export const describeEdcbTimelineBar = (
    bar: Pick<apid.EdcbTunerTimelineReserve, 'startAt' | 'endAt' | 'title' | 'stationName'>,
): string => {
    const start = new Date(bar.startAt);
    const end = new Date(bar.endAt);
    const pad = (value: number): string => String(value).padStart(2, '0');

    const startText = `${pad(start.getMonth() + 1)}/${pad(start.getDate())} ${pad(start.getHours())}:${pad(start.getMinutes())}`;
    const endText = `${pad(end.getHours())}:${pad(end.getMinutes())}`;
    const station = bar.stationName === '' ? '' : ` (${bar.stationName})`;

    return `${startText}〜${endText} ${bar.title}${station}`;
};
