interface ProgramTimeRange {
    startAt: number;
    endAt: number;
}

/**
 * 放送予定期間内に開始する、まだ始まっていない番組かを判定する。
 */
export function isUpcomingProgramInRange(program: ProgramTimeRange, now: number, rangeEnd: number): boolean {
    return program.startAt > now && program.startAt < rangeEnd && program.endAt > now;
}

const nonProgramTitle = /^(?:放送休止(?:中)?|試験放送(?:中)?|試験電波(?:発射中|送出中)?|番組(?:放送)?案内|放送案内)$/;

/**
 * 番組名が明示的な放送休止・試験放送・案内表示だけで構成されているかを返す。
 * 通常番組の説明的なタイトルに含まれる語は除外しない。
 */
export function isNonProgramTitle(name: string): boolean {
    return nonProgramTitle.test(name.trim());
}

interface MergeableProgramRow {
    wave: string | null;
    programName: string;
    startAt: number;
    endAt: number;
    channelCount: number;
}

/**
 * 同じ放送波で、番組名・開始・終了が同じ行を 1 行にまとめる (県域別の同時放送や、同名の別サービスで同じ番組が並ぶため)。
 * 先頭の行を残して channelCount を数え、時刻順を保つ。放送波が違う行はまとめない
 * @param rows: 時刻順の行
 */
export function mergeSameProgramRows<T extends MergeableProgramRow>(rows: T[]): T[] {
    const merged: T[] = [];
    const indexByKey = new Map<string, number>();
    for (const row of rows) {
        const key = `${row.wave ?? ''}\u0000${row.programName}\u0000${row.startAt}\u0000${row.endAt}`;
        const index = indexByKey.get(key);
        if (typeof index === 'undefined') {
            indexByKey.set(key, merged.length);
            merged.push({ ...row });
            continue;
        }
        merged[index].channelCount += 1;
    }

    return merged;
}
