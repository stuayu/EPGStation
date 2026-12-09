import { EdcbRecInfo, EdcbReserve } from './EdcbXml';

export interface ChannelKey {
    id: number;
    networkId: number;
    serviceId: number;
}

export interface ExistingReserve {
    channelId: number;
    startAt: number;
    endAt: number;
}

export type ReservePlanStatus = 'importable' | 'duplicate' | 'unknownChannel' | 'ended' | 'disabled';

export interface RecordedKey {
    id: number;
    channelId: number;
    startAt: number;
}

/**
 * networkId + serviceId の組で局を引く索引を作る。キーは `${networkId}:${serviceId}`。
 * planReserveImport と matchRecInfos で同じ索引を使う。
 * @param channels: ChannelKey[] 局一覧
 * @return Map<string, ChannelKey> 索引
 */
function buildChannelIndex(channels: ChannelKey[]): Map<string, ChannelKey> {
    const index = new Map<string, ChannelKey>();
    for (const channel of channels) {
        index.set(`${channel.networkId}:${channel.serviceId}`, channel);
    }
    return index;
}

/**
 * EDCB 予約の取り込み計画を立てる。判定順は unknownChannel → ended → disabled →
 * duplicate → importable の順で厳守する。重複は同一 channelId の既存予約との重なりが
 * 短い方の番組長の半分を厳密に超える場合だけ成立する (等しい場合は重複ではない)。
 * 入力の予約順序を保持し、入力は書き換えない (純粋関数)。
 * @param reserves: EdcbReserve[] 取り込み対象の予約
 * @param channels: ChannelKey[] 利用可能な局
 * @param existing: ExistingReserve[] 既存予約 (重複判定用)
 * @param now: number 現在時刻 (unix ミリ秒)
 * @return { reserve: EdcbReserve; channelId: number | null; status: ReservePlanStatus }[]
 *         予約ごとの引いた局 id (不明なら null) と状態
 */
export function planReserveImport(
    reserves: EdcbReserve[],
    channels: ChannelKey[],
    existing: ExistingReserve[],
    now: number,
): { reserve: EdcbReserve; channelId: number | null; status: ReservePlanStatus }[] {
    const channelIndex = buildChannelIndex(channels);
    return reserves.map(reserve => {
        const channel = channelIndex.get(`${reserve.networkId}:${reserve.serviceId}`);
        if (channel === undefined) {
            return { reserve, channelId: null, status: 'unknownChannel' };
        }
        if (reserve.endAt <= now) {
            return { reserve, channelId: channel.id, status: 'ended' };
        }
        if (reserve.enabled === false) {
            return { reserve, channelId: channel.id, status: 'disabled' };
        }
        let duplicate = false;
        for (const e of existing) {
            if (e.channelId !== channel.id) continue;
            const overlap = Math.min(reserve.endAt, e.endAt) - Math.max(reserve.startAt, e.startAt);
            if (overlap <= 0) continue;
            const shorter = Math.min(reserve.endAt - reserve.startAt, e.endAt - e.startAt);
            if (overlap > shorter / 2) {
                duplicate = true;
                break;
            }
        }
        if (duplicate) {
            return { reserve, channelId: channel.id, status: 'duplicate' };
        }
        return { reserve, channelId: channel.id, status: 'importable' };
    });
}

/**
 * EDCB 録画情報を既存録画へ対応づける。同一 channelId かつ開始時刻差が toleranceMs 以内
 * (境界含む) の候補がちょうど1件のときだけ仮対応づけする。仮対応づけの結果、1つの録画
 * (recordedId) に複数の info が当たっている場合はその対応を全て除外する。局を引けない
 * info・候補0件・候補2件以上の info は結果に含めない。入力の順序を保持し、入力は
 * 書き換えない (純粋関数)。
 * @param infos: EdcbRecInfo[] 対応づける録画情報
 * @param channels: ChannelKey[] 利用可能な局
 * @param recorded: RecordedKey[] 既存録画
 * @param toleranceMs: number 開始時刻の許容差 (ミリ秒)
 * @return { info: EdcbRecInfo; recordedId: number }[] 対応づけた結果
 */
export function matchRecInfos(
    infos: EdcbRecInfo[],
    channels: ChannelKey[],
    recorded: RecordedKey[],
    toleranceMs: number,
): { info: EdcbRecInfo; recordedId: number }[] {
    const channelIndex = buildChannelIndex(channels);
    const tentative: { info: EdcbRecInfo; recordedId: number }[] = [];
    for (const info of infos) {
        const channel = channelIndex.get(`${info.networkId}:${info.serviceId}`);
        if (channel === undefined) continue;
        const candidates = recorded.filter(
            r => r.channelId === channel.id && Math.abs(r.startAt - info.startAt) <= toleranceMs,
        );
        if (candidates.length === 1) {
            tentative.push({ info, recordedId: candidates[0].id });
        }
    }

    const countByRecorded = new Map<number, number>();
    for (const t of tentative) {
        countByRecorded.set(t.recordedId, (countByRecorded.get(t.recordedId) ?? 0) + 1);
    }
    return tentative.filter(t => countByRecorded.get(t.recordedId) === 1);
}
