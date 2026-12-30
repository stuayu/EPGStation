import type * as apid from '../../../../../api';
import type IEdcbApiModel from '@/model/api/edcb/IEdcbApiModel';

type Reader = Pick<IEdcbApiModel, 'getStatus' | 'getControlActivity' | 'getControlReserves' | 'getReserves'>;
type Cached<T> = { promise: Promise<T>; expires: number };
type EdcbReaderCache = { status?: Cached<apid.EdcbStatus>; activity?: Cached<apid.EdcbActivity>; reserves?: Cached<apid.EdcbControlReserves>; plan?: Cached<apid.EdcbReserves> };
const caches = new WeakMap<Reader, EdcbReaderCache>();
const TTL_MS = 12_000;
export const EDCB_DASHBOARD_REFRESH_MS = 30_000;

function cacheFor(reader: Reader): EdcbReaderCache {
    const existing = caches.get(reader);
    if (existing !== undefined) return existing;
    const cache: EdcbReaderCache = {};
    caches.set(reader, cache);
    return cache;
}

/** 多重マウントや同時socket通知でも同じGETを共有し、失敗した応答を有効にしない。 */
function getCached<T>(read: () => Promise<T>, old: Cached<T> | undefined, set: (value: Cached<T> | undefined) => void): Promise<T> {
    if (old !== undefined && Date.now() < old.expires) return old.promise;
    const entry = { expires: Number.POSITIVE_INFINITY, promise: Promise.resolve().then(read) };
    set(entry);
    void entry.promise.then(
        () => { entry.expires = Date.now() + TTL_MS; },
        () => { entry.expires = 0; },
    );
    return entry.promise;
}

function status(reader: Reader, c: EdcbReaderCache): Promise<apid.EdcbStatus> {
    return getCached(() => reader.getStatus(), c.status, x => { c.status = x; });
}
const numericId = (value: number | null | undefined): value is number => Number.isSafeInteger(value) && (value ?? 0) > 0;
const properInterval = (startAt: number, endAt: number): boolean => Number.isFinite(startAt) && Number.isFinite(endAt) && startAt < endAt;

export interface DashboardEdcbRecording {
    tunerId: number;
    tunerName: string | null;
    /** API が割当から補った番組名。録画そのもの・EPGStation 番組との同一性には使用しない。 */
    assignedTitle: string | null;
}

export function selectEdcbRecordings(items: readonly apid.EdcbActivityTuner[]): DashboardEdcbRecording[] {
    const seen = new Set<number>();
    return items.flatMap(x => {
        if (x.recording !== true || !Number.isSafeInteger(x.tunerId) || x.tunerId < 0 || seen.has(x.tunerId)) return [];
        seen.add(x.tunerId);
        return [{ tunerId: x.tunerId, tunerName: x.tunerName ?? null, assignedTitle: x.title ?? null }];
    });
}

export interface DashboardEdcbReserve {
    id: number;
    title: string;
    stationName: string | null;
    programId: number | null;
    channelId: number | null;
    startAt: number;
    endAt: number;
}

export function mapEdcbControlReserves(items: readonly apid.EdcbControlReserveItem[]): DashboardEdcbReserve[] {
    return items.filter(x => x.enabled === true && Number.isInteger(x.recMode) && x.recMode >= 0 && x.recMode <= 3).map(x => ({
        id: x.reserveId, title: x.title, stationName: x.stationName || null, programId: x.programId, channelId: x.channelId, startAt: x.startAt, endAt: x.endAt,
    }));
}

export function mapEdcbReservePlan(items: readonly apid.EdcbReservePlanItem[]): DashboardEdcbReserve[] {
    // unknownChannel は、有効状態を検証する前に判定されるため候補に含めない。
    // duplicate は時間帯の推定。番組IDの証拠ではないので、EPGStation行と統合しない。
    return items.filter(x => x.status === 'importable' || x.status === 'duplicate').map(x => ({
        id: x.reserveId, title: x.title, stationName: null, programId: null, channelId: x.channelId, startAt: x.startAt, endAt: x.endAt,
    }));
}

export async function readEdcbRecordings(reader: Reader): Promise<DashboardEdcbRecording[]> {
    const c = cacheFor(reader);
    if ((await status(reader, c)).allowControl !== true) return [];
    const data = await getCached(() => reader.getControlActivity(), c.activity, x => { c.activity = x; });
    return selectEdcbRecordings(data.tuners);
}

export async function readEdcbReserves(reader: Reader): Promise<DashboardEdcbReserve[]> {
    const c = cacheFor(reader);
    const config = await status(reader, c);
    if (config.showReserves !== true) return [];
    if (config.allowControl === true) {
        try {
            const data = await getCached(() => reader.getControlReserves(), c.reserves, x => { c.reserves = x; });
            return mapEdcbControlReserves(data.reserves);
        } catch (error) {
            if (config.configured !== true) throw error;
        }
    }
    if (config.configured !== true) return [];
    const data = await getCached(() => reader.getReserves(), c.plan, x => { c.plan = x; });
    return mapEdcbReservePlan(data.reserves);
}

type LocalReserve = Pick<apid.ReserveItem, 'id' | 'programId' | 'channelId' | 'startAt'>;
export type DashboardReserveRow<T extends LocalReserve> =
    | { kind: 'local'; id: number; startAt: number; local: T; edcb: boolean }
    | { kind: 'edcb'; id: number; startAt: number; edcb: DashboardEdcbReserve };
const exactKey = (value: { channelId: number | null; programId?: number | null }): string | null =>
    numericId(value.channelId) && numericId(value.programId) ? `${value.channelId}:${value.programId}` : null;

export function mergeEdcbDashboardReserves<T extends LocalReserve>(
    local: readonly T[], edcb: readonly DashboardEdcbReserve[], now: number, until: number,
): DashboardReserveRow<T>[] {
    const rows: DashboardReserveRow<T>[] = local.map(x => ({ kind: 'local', id: x.id, startAt: x.startAt, local: x, edcb: false }));
    const byKey = new Map<string, (DashboardReserveRow<T> & { kind: 'local' }) | null>();
    for (const row of rows) {
        if (row.kind !== 'local') continue;
        const k = exactKey(row.local);
        if (k !== null) byKey.set(k, byKey.has(k) ? null : row);
    }
    const eligibleEdcb = edcb.filter(x => numericId(x.id) && properInterval(x.startAt, x.endAt) && now < x.startAt && x.startAt <= until);
    const keyCounts = new Map<string, number>();
    for (const item of eligibleEdcb) {
        const k = exactKey(item);
        if (k !== null) keyCounts.set(k, (keyCounts.get(k) ?? 0) + 1);
    }
    const usedIds = new Set<number>();
    for (const x of eligibleEdcb) {
        if (usedIds.has(x.id)) continue;
        usedIds.add(x.id);
        const k = exactKey(x);
        const matching = k !== null && keyCounts.get(k) === 1 ? byKey.get(k) : null;
        if (matching != null) matching.edcb = true;
        else rows.push({ kind: 'edcb', id: x.id, startAt: x.startAt, edcb: x });
    }
    return rows.sort((a, b) => a.startAt - b.startAt);
}
