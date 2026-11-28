import type * as apid from '../../../api';
import type { DlnaCopyProtection, DlnaItemMetadata, DlnaItemView, DlnaResourceSummary } from '../model/api/dlna/DlnaTypes';

/**
 * DLNA 機器のコンテンツを表示・判定するための純粋関数群。
 * I/O と Node API を使わない (クライアントの bundle から読まれる)。
 */

/** コピー制御の表示区分 */
export type CopyControlKind = 'absent' | 'unknown' | 'none' | 'count';

/** コピー制御の表示内容 */
export interface CopyControlView {
    kind: CopyControlKind;
    label: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> => {
    return typeof value === 'object' && value !== null && Array.isArray(value) === false;
};

const asString = (value: unknown): string | null => (typeof value === 'string' ? value : null);

const asNumber = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) === true ? value : null);

const asBoolean = (value: unknown): boolean => value === true;

/**
 * サーバが保存した残りコピー回数の JSON を読む。形が合わなければ null (未取得として扱う)
 * @param raw: unknown
 * @return DlnaCopyProtection | null
 */
export const parseCopyProtection = (raw: unknown): DlnaCopyProtection | null => {
    if (isRecord(raw) === false) {
        return null;
    }

    // known が false のときは copyCount を見ない (サーバの規約と同じ)
    const known = raw.known === true;

    return {
        copyCount: known === true ? asNumber(raw.copyCount) : null,
        known,
        source: asString(raw.source) ?? '',
    };
};

/**
 * metadata の要約を読む。欠けた項目は安全側の値 (移動不可の判定に使うため isMoveSupported は既定 false)
 * @param raw: unknown
 * @return DlnaItemMetadata
 */
export const parseItemMetadata = (raw: unknown): DlnaItemMetadata => {
    const meta: Record<string, unknown> = isRecord(raw) === true ? raw : {};

    return {
        referenceId: asString(meta.referenceId),
        date: asString(meta.date),
        writeStatus: asString(meta.writeStatus),
        isBroadcast: asBoolean(meta.isBroadcast),
        isProtected: asBoolean(meta.isProtected),
        isMoveSupported: asBoolean(meta.isMoveSupported),
        isTransactionMoveSupported: asBoolean(meta.isTransactionMoveSupported),
        childCount: asNumber(meta.childCount),
    };
};

/**
 * 配信リソースの要約を読む。添字が 1 未満の要素は捨てる (転送の resourceIndex に使えないため)
 * @param raw: unknown
 * @return DlnaResourceSummary[]
 */
export const parseResources = (raw: unknown): DlnaResourceSummary[] => {
    if (Array.isArray(raw) === false) {
        return [];
    }

    const resources: DlnaResourceSummary[] = [];
    for (const value of raw) {
        if (isRecord(value) === false) {
            continue;
        }
        const index = asNumber(value.index) ?? 0;
        if (index < 1) {
            continue;
        }
        resources.push({
            index,
            protocolInfo: asString(value.protocolInfo) ?? '',
            isDtcp: asBoolean(value.isDtcp),
            isOriginal: typeof value.isOriginal === 'boolean' ? value.isOriginal : null,
            isConverted: asBoolean(value.isConverted),
            qualityLabel: asString(value.qualityLabel),
            durationMs: asNumber(value.durationMs),
            resolution: asString(value.resolution),
            videoCodec: asString(value.videoCodec),
            bitrate: asNumber(value.bitrate),
            sizeBytes: asNumber(value.sizeBytes),
            cleartextSizeBytes: asNumber(value.cleartextSizeBytes),
        });
    }

    return resources;
};

/**
 * API の 1 件 (api.d.ts の DlnaItem) を画面用の形へ変換する
 * @param raw: apid.DlnaItem
 * @return DlnaItemView
 */
export const parseDlnaItem = (raw: apid.DlnaItem): DlnaItemView => {
    return {
        id: raw.id,
        deviceId: raw.deviceId,
        objectId: raw.objectId,
        parentId: raw.parentId,
        kind: raw.kind === 'container' ? 'container' : 'item',
        title: raw.title,
        upnpClass: raw.upnpClass,
        metadata: parseItemMetadata(raw.metadata),
        protection: parseCopyProtection(raw.protection),
        resources: parseResources(raw.resources),
        durationSec: raw.durationSec,
        startAt: raw.startAt,
        channelName: raw.channelName,
        stale: raw.stale === true,
        updatedAt: raw.updatedAt,
    };
};

/**
 * 残りコピー回数の表示内容。
 * 数値 = 残り回数 / 0 = コピー不可 (移動で録画が消える) / null = 不明 / 値そのものが無い = 未取得 を区別する。
 * 取れていない値を 0 や「無制限」に読み替えない。
 * @param protection: DlnaCopyProtection | null
 * @return CopyControlView
 */
export const formatCopyControl = (protection: DlnaCopyProtection | null): CopyControlView => {
    if (protection === null) {
        return { kind: 'absent', label: '未取得' };
    }
    if (protection.copyCount === null) {
        return { kind: 'unknown', label: '不明' };
    }
    if (protection.copyCount === 0) {
        return { kind: 'none', label: 'コピー不可 (移動で録画が消える)' };
    }

    return { kind: 'count', label: `残 ${protection.copyCount} 回` };
};

/**
 * 移動 (転送) できない理由。できるなら null。
 * 判定は pydtcpip TUI の選択条件 (放送・保護・原本なし・フォルダ) と同じにする。
 * @param item: DlnaItemView
 * @return string | null
 */
export const getMoveBlockReason = (item: DlnaItemView): string | null => {
    if (item.kind === 'container') {
        return 'フォルダは移動できません';
    }
    if (item.metadata.isBroadcast === true) {
        return '放送中の番組は移動できません';
    }
    if (item.metadata.isProtected === true || item.metadata.writeStatus === 'PROTECTED') {
        return '保護中の録画です。機器側で保護を解除してください';
    }
    if (item.metadata.isMoveSupported !== true) {
        return 'この機器は移動に対応していません';
    }
    if (item.resources.length === 0) {
        return '配信リソースがありません';
    }
    // 原本だと分かっているリソースが 1 つも無いときだけ止める (原本か不明なものは通し、警告は事前確認に任せる)
    if (item.resources.every(resource => resource.isOriginal === false) === true) {
        return '原本画質の配信がありません';
    }

    return null;
};

/**
 * 転送要求に使う既定のリソース添字。原本 (isOriginal が true) を優先し、無ければ先頭。リソースが無ければ null
 * @param item: DlnaItemView
 * @return number | null
 */
export const getDefaultResourceIndex = (item: DlnaItemView): number | null => {
    const original = item.resources.find(resource => resource.isOriginal === true);
    if (typeof original !== 'undefined') {
        return original.index;
    }

    return item.resources.length > 0 ? item.resources[0].index : null;
};

/**
 * 画質の選択肢の表示名。原本かどうかは「原本 / 変換版 / 原本か不明」で区別する
 * @param resource: DlnaResourceSummary
 * @return string
 */
export const describeDlnaResource = (resource: DlnaResourceSummary): string => {
    const quality = resource.qualityLabel ?? '画質不明';
    let origin = '原本か不明';
    if (resource.isOriginal === true) {
        origin = '原本';
    } else if (resource.isOriginal === false || resource.isConverted === true) {
        origin = '変換版';
    }
    const protection = resource.isDtcp === true ? ' ・保護' : '';

    return `${resource.index}. ${quality} (${origin}${protection})`;
};

/**
 * 一覧の「録画モード・画質」列の表示。機器が返した画質名 (既定のリソース) をそのまま出す。
 * 録画モードを表す別の値はキャッシュしていないため、取れていない値は作らない
 * @param item: DlnaItemView
 * @return string
 */
export const describeDlnaQuality = (item: DlnaItemView): string => {
    if (item.kind === 'container') {
        return '';
    }
    const index = getDefaultResourceIndex(item);
    const resource = item.resources.find(candidate => candidate.index === index);

    return resource?.qualityLabel ?? '—';
};

/**
 * 長さの表示。秒を「1:02:03」か「2:03」にする。不明は —
 * @param durationSec: number | null
 * @return string
 */
export const formatDurationLabel = (durationSec: number | null): string => {
    if (durationSec === null || durationSec < 0) {
        return '—';
    }

    const total = Math.round(durationSec);
    const hour = Math.floor(total / 3600);
    const minute = Math.floor((total % 3600) / 60);
    const second = total % 60;
    const pad = (value: number): string => String(value).padStart(2, '0');

    return hour > 0 ? `${hour}:${pad(minute)}:${pad(second)}` : `${minute}:${pad(second)}`;
};

/**
 * 放送日時の表示。時刻が分かれば時刻まで、日付だけなら日付 (推測で時刻を足さない)、無ければ —
 * 時刻の表示は端末のロケールに従うため、テストでは有無だけを見る
 * @param startAt: number | null
 * @param date: string | null DIDL の date
 * @return string
 */
export const formatBroadcastStart = (startAt: number | null, date: string | null): string => {
    if (startAt !== null) {
        return new Date(startAt).toLocaleString('ja-JP', {
            month: 'numeric',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
        });
    }
    if (date !== null && date.trim() !== '') {
        return date.slice(0, 10);
    }

    return '—';
};

/**
 * 時刻 (epoch ms) の表示。null は —
 * @param at: number | null
 * @return string
 */
export const formatDlnaTimestamp = (at: number | null): string => {
    if (at === null) {
        return '—';
    }

    return new Date(at).toLocaleString('ja-JP', {
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
    });
};

/**
 * 機器が未検証のプロファイルかどうか (機器一覧の capabilities に保存されている)
 * @param device: apid.DlnaDevice
 * @return boolean
 */
export const isProfileUnverified = (device: apid.DlnaDevice): boolean => {
    return device.capabilities?.profileUnverified === true;
};
