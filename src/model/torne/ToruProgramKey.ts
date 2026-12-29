import { ToruBroadcastGroup, ToruProgramIdentity } from './ToruCountTypes';

/** 地上波の同時ネットを判定するキー。必要な EPG 属性が欠ける場合は番組を分けたままにする。 */
export function toruProgramGroupKey(program: ToruProgramIdentity, group: ToruBroadcastGroup): string {
    if (group !== 1 || typeof program.name !== 'string' || program.description === undefined) {
        return `program/${group}/${program.id}`;
    }
    const startAt = program.startAt instanceof Date ? program.startAt.getTime() : program.startAt;
    const endAt = program.endAt instanceof Date ? program.endAt.getTime() : program.endAt;
    return JSON.stringify([
        group,
        normalizeToruProgramText(program.name),
        startAt,
        endAt,
        normalizeToruProgramText(program.description ?? ''),
    ]);
}

export function normalizeToruProgramText(value: string): string {
    return value
        .normalize('NFKC')
        .replace(/[\[(【](?:字|解|デ|二|多|双|再|新|終|映|前|後|初|生|字幕|吹|SS|S|5\.1|HV|4K)[\])】]/giu, '')
        .replace(/[\s\u3000]+/gu, '');
}
