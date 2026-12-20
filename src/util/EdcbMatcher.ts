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

export interface RecordedFileKey {
    id: number;
    fileName: string;
}

/**
 * networkId + serviceId の組で局を引く索引を作る。キーは `${networkId}:${serviceId}`。
 * planReserveImport で使う。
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
        // recMode 4 は視聴予約なので録画予約にしない
        if (reserve.enabled === false || reserve.recMode === 4) {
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
 * パス文字列からベースネームを取り出す。EDCB の filePath は Windows パス、
 * EPGStation 側の動画ファイルパスはローカルパスのため、両方の区切り (\ と /)
 * を同じ規則で剥がして比較する。
 * @param filePath: string パス (区切りは \ と / の両方)
 * @return string ベースネーム (末尾が区切りの場合は空文字)
 */
export function getFileNameBasename(filePath: string): string {
    const parts = filePath.split(/[\\/]/);
    return parts[parts.length - 1];
}

/**
 * EDCB 録画情報を既存録画へファイル名で対応づける。時刻や局は使わない。
 * EDCB の filePath のベースネームと、登録済み動画ファイルのベースネームが
 * 一致する録画だけを対象にする。同じベースネームが EDCB 側の info で複数、
 * あるいは EPGStation 側の動画ファイル (録画を問わず) で複数ある場合は、
 * そのベースネームの info・動画ファイルを全て対象外にする。ベースネームが
 * 空の info・動画ファイルも対象外。入力の順序を保持し、入力は書き換えない (純粋関数)。
 * @param infos: EdcbRecInfo[] 対応づける録画情報
 * @param recorded: RecordedFileKey[] 既存録画の動画ファイル (録画 id とベースネーム)
 * @return { info: EdcbRecInfo; recordedId: number }[] 対応づけた結果
 */
export function matchRecInfosByFileName(
    infos: EdcbRecInfo[],
    recorded: RecordedFileKey[],
): { info: EdcbRecInfo; recordedId: number }[] {
    const infoCountByFileName = new Map<string, number>();
    for (const info of infos) {
        const fileName = getFileNameBasename(info.filePath);
        if (fileName === '') continue;
        infoCountByFileName.set(fileName, (infoCountByFileName.get(fileName) ?? 0) + 1);
    }
    const recordedCountByFileName = new Map<string, number>();
    for (const key of recorded) {
        if (key.fileName === '') continue;
        recordedCountByFileName.set(key.fileName, (recordedCountByFileName.get(key.fileName) ?? 0) + 1);
    }

    const result: { info: EdcbRecInfo; recordedId: number }[] = [];
    for (const info of infos) {
        const fileName = getFileNameBasename(info.filePath);
        if (fileName === '') continue;
        // 両側でベースネームがちょうど 1 件だけときだけ対応づく (片側でも複数は対象外)
        if ((infoCountByFileName.get(fileName) ?? 0) !== 1) continue;
        if ((recordedCountByFileName.get(fileName) ?? 0) !== 1) continue;
        const key = recorded.find(r => r.fileName === fileName);
        if (key === undefined) continue;
        result.push({ info, recordedId: key.id });
    }
    return result;
}
