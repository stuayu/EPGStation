import { RegionalToruRecord, ToruProgramIdentity } from './ToruCountTypes';
import { toruRegionsOfService } from './ToruRegion';

const GROUP_BY_TYPE: Record<string, number> = {
    GR: 1,
    BS: 2,
    CS: 5,
    ...Object.fromEntries(Array.from({ length: 40 }, (_value, index) => [`NW${index + 1}`, 1])),
};

export interface MatchedToruCount {
    programId: string;
    record: RegionalToruRecord;
}

export default class ToruCountMatcher {
    /**
     * EPG 番組を放送グループ/SID/EID/地域/時間で照合する。
     * NID がない外部データのため、候補が一意でないレコードは安全側に倒して除外する。
     * @param records 地域別 API レコード
     * @param programs EPGStation 番組データ
     * @return 一意に照合できた番組
     */
    public match(records: readonly RegionalToruRecord[], programs: readonly ToruProgramIdentity[]): MatchedToruCount[] {
        const matches: MatchedToruCount[] = [];
        const programByKey = new Map<string, ToruProgramIdentity[]>();
        for (const program of programs) {
            const group = program.channelType === undefined ? undefined : GROUP_BY_TYPE[program.channelType];
            if (group === undefined) continue;
            const key = `${group}/${program.serviceId}/${program.eventId}`;
            const list = programByKey.get(key) ?? [];
            list.push(program);
            programByKey.set(key, list);
        }

        for (const record of records) {
            if (record.eventId === 0) continue;
            const list = programByKey.get(`${record.group}/${record.serviceId}/${record.eventId}`) ?? [];
            const candidates = list.filter(program => {
                const startAt = toMillis(program.startAt);
                const endAt = toMillis(program.endAt);
                if (!Number.isFinite(startAt) || !Number.isFinite(endAt) || endAt <= startAt) return false;
                if (record.group === 1) {
                    if (!toruRegionsOfService(program.serviceId).includes(record.regionId)) return false;
                }
                return true;
            });
            if (candidates.length !== 1) continue;
            matches.push({ programId: candidates[0].id, record });
        }
        return matches;
    }
}

function toMillis(value: number | Date): number {
    return value instanceof Date ? value.getTime() : value;
}
