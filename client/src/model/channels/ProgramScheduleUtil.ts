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
