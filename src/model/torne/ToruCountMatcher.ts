import { RegionalToruRecord, ToruProgramIdentity } from './ToruCountTypes';
import { toruProgramGroupKey } from './ToruProgramKey';
import { toruRegionsOfService } from './ToruRegion';

const GROUP_BY_TYPE: Record<string, number> = {
    GR: 1,
    BS: 2,
    CS: 5,
    ...Object.fromEntries(Array.from({ length: 40 }, (_value, index) => [`NW${index + 1}`, 1])),
};

export interface MatchedToruCount {
    programId: string;
    /** 複数の EPG 行が同じ service / event と同一番組を表す場合の全 ID */
    programIds?: string[];
    record: RegionalToruRecord;
}

export type ToruProgramCandidates = ToruProgramIdentity | ToruProgramIdentity[];

export default class ToruCountMatcher {
    /**
     * EPG 番組を放送グループ/SID/EID/地域/時間で照合する。
     * NID がない外部データのため、候補の EPG 番組情報が一致しないレコードは安全側に倒して除外する。
     * @param records 地域別 API レコード
     * @param programs EPGStation 番組データ
     * @return 一意に照合できた番組
     */
    public match(records: readonly RegionalToruRecord[], programs: readonly ToruProgramIdentity[]): MatchedToruCount[] {
        const programByKey = this.index(programs);
        const matches: MatchedToruCount[] = [];
        for (const record of records) {
            const candidates = findUniqueCandidates(record, programByKey.get(recordKey(record)) ?? []);
            if (candidates !== null) matches.push(toMatch(record, candidates));
        }
        return matches;
    }

    /** 集約処理へ一件ずつ渡し、大量応答の中間配列を作らず Operator に制御を返す。 */
    public async forEachMatchYielding(
        records: readonly RegionalToruRecord[],
        programs: readonly ToruProgramIdentity[],
        callback: (record: RegionalToruRecord, candidates: ToruProgramCandidates) => void,
    ): Promise<void> {
        const programByKey = new Map<string, ToruProgramIdentity[]>();
        for (let index = 0; index < programs.length; index += 1) {
            const program = programs[index];
            const group = program.channelType === undefined ? undefined : GROUP_BY_TYPE[program.channelType];
            if (group !== undefined) {
                const key = `${group}/${program.serviceId}/${program.eventId}`;
                const list = programByKey.get(key) ?? [];
                list.push(program);
                programByKey.set(key, list);
            }
            if (index > 0 && index % YIELD_INTERVAL === 0) await yieldToEventLoop();
        }

        for (let index = 0; index < records.length; index += 1) {
            const record = records[index];
            const candidates = findUniqueCandidates(record, programByKey.get(recordKey(record)) ?? []);
            if (candidates !== null) callback(record, candidates);
            if (index > 0 && index % YIELD_INTERVAL === 0) await yieldToEventLoop();
        }
    }

    private index(programs: readonly ToruProgramIdentity[]): Map<string, ToruProgramIdentity[]> {
        const programByKey = new Map<string, ToruProgramIdentity[]>();
        for (const program of programs) {
            const group = program.channelType === undefined ? undefined : GROUP_BY_TYPE[program.channelType];
            if (group === undefined) continue;
            const key = `${group}/${program.serviceId}/${program.eventId}`;
            const list = programByKey.get(key) ?? [];
            list.push(program);
            programByKey.set(key, list);
        }
        return programByKey;
    }
}

const YIELD_INTERVAL = 8192;

function recordKey(record: RegionalToruRecord): string {
    return `${record.group}/${record.serviceId}/${record.eventId}`;
}

function findUniqueCandidates(
    record: RegionalToruRecord,
    candidates: readonly ToruProgramIdentity[],
): ToruProgramCandidates | null {
    if (record.eventId === 0) return null;
    let first: ToruProgramIdentity | null = null;
    let firstKey = '';
    let matches: ToruProgramIdentity[] | null = null;
    for (const program of candidates) {
        const startAt = toMillis(program.startAt);
        const endAt = toMillis(program.endAt);
        if (!Number.isFinite(startAt) || !Number.isFinite(endAt) || endAt <= startAt) continue;
        if (record.group === 1 && !toruRegionsOfService(program.serviceId).includes(record.regionId)) continue;
        if (first === null) {
            first = program;
            firstKey = toruProgramGroupKey(program, record.group);
            continue;
        }
        if (toruProgramGroupKey(program, record.group) !== firstKey) return null;
        if (matches === null) matches = [first];
        matches.push(program);
    }
    return matches ?? first;
}

function toMatch(record: RegionalToruRecord, candidates: ToruProgramCandidates): MatchedToruCount {
    if (Array.isArray(candidates)) {
        return { programId: candidates[0].id, programIds: candidates.map(program => program.id), record };
    }
    return { programId: candidates.id, record };
}

function yieldToEventLoop(): Promise<void> {
    return new Promise(resolve => setImmediate(resolve));
}

function toMillis(value: number | Date): number {
    return value instanceof Date ? value.getTime() : value;
}
