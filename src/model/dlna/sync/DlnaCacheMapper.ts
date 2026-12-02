import type {
    DlnaDevice,
    DlnaItem,
    DlnaObject,
    DlnaProtectionValue,
    DlnaResource,
    DlnaSupportValue,
} from '../sidecar/DlnaSidecarProtocol';

/** external_item の 1 行ぶん (lastSeenSyncId と stale を除く。同期処理が付ける) */
export interface DlnaItemRow {
    deviceId: number;
    objectId: string;
    parentId: string;
    kind: 'container' | 'item';
    title: string;
    upnpClass: string | null;
    metadata: string;
    protection: string | null;
    resources: string;
    durationSec: number | null;
    startAt: number | null;
    channelName: string | null;
}

/** external_device の保存内容 (id と時刻を除く) */
export interface DlnaDeviceFields {
    udn: string;
    friendlyName: string;
    manufacturer: string | null;
    modelName: string | null;
    modelNumber: string | null;
    location: string;
    profile: string;
    capabilities: string;
}

/** 文字列カラムの長さ上限 (varchar(191) / varchar(64) に合わせる) */
export namespace DlnaCacheMapper {
    export const OBJECT_ID_MAX_LENGTH = 191;
    export const UDN_MAX_LENGTH = 191;
    export const PROFILE_MAX_LENGTH = 64;
    /** 録画の放送日時として扱う DIDL の date の形 (時刻まで含むもの) */
    export const DATE_TIME_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/u;
}

/**
 * DIDL の upnp:channelName を保存用の値にする。空白だけ・無い値は null (推測で埋めない)
 * @param channelName: string | null | undefined sidecar が返した値
 * @return string | null
 */
export const toChannelNameColumn = (channelName: string | null | undefined): string | null => {
    if (typeof channelName !== 'string') {
        return null;
    }
    const trimmed = channelName.trim();

    return trimmed === '' ? null : trimmed;
};

/**
 * 機器の情報を保存用の列へ変換する
 * @param device: DlnaDevice sidecar が返した機器 (describe 済み)
 * @return DlnaDeviceFields
 */
export const toDeviceFields = (device: DlnaDevice): DlnaDeviceFields => {
    return {
        udn: device.udn.slice(0, DlnaCacheMapper.UDN_MAX_LENGTH),
        friendlyName: device.friendlyName,
        manufacturer: device.manufacturer,
        modelName: device.modelName,
        modelNumber: device.modelNumber,
        location: device.location,
        profile: device.profile.name.slice(0, DlnaCacheMapper.PROFILE_MAX_LENGTH),
        // 機器の能力。実機検証が不足している機器族かどうかを持つ
        capabilities: JSON.stringify({ profileUnverified: device.profile.unverified === true }),
    };
};

/**
 * DIDL の date から放送開始時刻 (epoch ms) を求める。時刻を含まない日付だけの値は null (推測しない)
 * @param date: string | null
 * @return number | null
 */
export const parseDlnaStartAt = (date: string | null): number | null => {
    if (date === null || DlnaCacheMapper.DATE_TIME_PATTERN.test(date) === false) {
        return null;
    }
    const parsed = Date.parse(date);

    return Number.isFinite(parsed) ? parsed : null;
};

/**
 * 残りコピー回数を保存用の JSON へ変換する (不明と 0 を区別する)
 * @param value: DlnaProtectionValue
 * @return string
 */
export const toProtectionJson = (value: DlnaProtectionValue): string => {
    return JSON.stringify({
        copyCount: value.known === true ? value.copyCount : null,
        known: value.known === true,
        source: value.known === true ? value.source : '',
    });
};

/**
 * 保存済みの残りコピー回数 (toProtectionJson の出力) から回数を読む。
 * 不明 (known が false)・保存なし・形の崩れたものは null。0 とは区別する。
 * @param json: string | null
 * @return number | null
 */
export const readStoredCopyCount = (json: string | null): number | null => {
    if (json === null) return null;
    try {
        const value: unknown = JSON.parse(json);
        if (typeof value !== 'object' || value === null) return null;
        const { known, copyCount } = value as { known?: unknown; copyCount?: unknown };

        return known === true && typeof copyCount === 'number' && Number.isSafeInteger(copyCount) ? copyCount : null;
    } catch {
        return null;
    }
};

/**
 * 配信リソースの要約を作る。機器が返した URL は含めない (認証情報を含みうるため)
 * @param resources: DlnaResource[]
 * @return string JSON 配列
 */
export const toResourcesJson = (resources: DlnaResource[]): string => {
    const summaries = resources.map(resource => ({
        index: resource.index,
        protocolInfo: resource.protocolInfo,
        isDtcp: resource.isDtcp,
        isOriginal: resource.isOriginal,
        // 不明は null のまま保存する (false と読み替えない)
        isConverted: resource.isConverted ?? null,
        // 移動専用の版かどうか・版の種別。旧 sidecar や版の情報が無い機器は null
        isMoveOnly: resource.isMoveOnly ?? null,
        variantKind: resource.variantKind ?? null,
        qualityLabel: resource.qualityLabel,
        durationMs: resource.durationMs,
        resolution: resource.resolution,
        videoCodec: resource.videoCodec,
        bitrate: resource.bitrate,
        sizeBytes: resource.sizeBytes,
        cleartextSizeBytes: resource.cleartextSizeBytes,
    }));

    return JSON.stringify(summaries);
};

/**
 * Move 対応の三値を保存用の形にする。sidecar が省略したとき (旧 sidecar) は unknown として保存する。
 * 省略を unsupported と読み替えない (pydtcpip は省略を非対応の証拠にしないと明記している)
 * @param value: DlnaSupportValue | undefined
 * @return DlnaSupportValue
 */
export const toSupportValue = (value: DlnaSupportValue | undefined): DlnaSupportValue => {
    if (value === undefined || value === null) {
        return { status: 'unknown', source: null };
    }
    if (value.status === 'supported' || value.status === 'unsupported') {
        return { status: value.status, source: typeof value.source === 'string' ? value.source : null };
    }

    return { status: 'unknown', source: null };
};

/**
 * 録画 (item) の metadata 要約 (生の DIDL は保存しない)
 * @param item: DlnaItem
 * @return string JSON
 */
const toItemMetadataJson = (item: DlnaItem): string => {
    return JSON.stringify({
        referenceId: item.referenceId,
        date: item.date,
        writeStatus: item.writeStatus,
        isBroadcast: item.isBroadcast,
        channelNumber: item.channelNumber ?? null,
        description: item.description ?? null,
        longDescription: item.longDescription ?? null,
        scheduledStartTime: item.scheduledStartTime ?? null,
        scheduledEndTime: item.scheduledEndTime ?? null,
        genres: item.genres ?? [],
        isProtected: item.isProtected,
        // 旧フィールド (supported のときだけ true)
        isMoveSupported: item.isMoveSupported,
        isTransactionMoveSupported: item.isTransactionMoveSupported,
        // 三値の対応状況 (新形式)
        moveSupport: toSupportValue(item.moveSupport),
        transactionMoveSupport: toSupportValue(item.transactionMoveSupport),
    });
};

/**
 * ContentDirectory の 1 件を保存用の行へ変換する。親フォルダの objectId は呼び出し側 (browse 中のフォルダ) が決める。
 * objectId や parentId が列の上限を超える場合は null (同期側で読み飛ばす)。
 * @param deviceId: number
 * @param parentId: string browse した親フォルダの objectId
 * @param object: DlnaObject
 * @return DlnaItemRow | null
 */
export const toItemRow = (deviceId: number, parentId: string, object: DlnaObject): DlnaItemRow | null => {
    if (
        object.objectId.length === 0 ||
        object.objectId.length > DlnaCacheMapper.OBJECT_ID_MAX_LENGTH ||
        parentId.length > DlnaCacheMapper.OBJECT_ID_MAX_LENGTH
    ) {
        return null;
    }

    if (object.kind === 'container') {
        return {
            deviceId,
            objectId: object.objectId,
            parentId,
            kind: 'container',
            title: object.title,
            upnpClass: null,
            metadata: JSON.stringify({ childCount: object.childCount }),
            protection: null,
            resources: '[]',
            durationSec: null,
            startAt: null,
            channelName: null,
        };
    }

    return {
        deviceId,
        objectId: object.objectId,
        parentId,
        kind: 'item',
        title: object.title,
        upnpClass: object.upnpClass,
        metadata: toItemMetadataJson(object),
        protection: toProtectionJson(object.remainingCopies),
        resources: toResourcesJson(object.resources),
        durationSec: object.durationMs !== null ? Math.round(object.durationMs / 1000) : null,
        startAt: parseDlnaStartAt(object.date),
        channelName: toChannelNameColumn(object.channelName),
    };
};

/**
 * 行の内容を比べるための指紋。同期 id・stale・時刻を含めない (内容が同じなら書き込みを省く)
 * @param row: DlnaItemRow
 * @return string
 */
export const fingerprintItemRow = (row: DlnaItemRow): string => {
    return JSON.stringify([
        row.parentId,
        row.kind,
        row.title,
        row.upnpClass,
        row.metadata,
        row.protection,
        row.resources,
        row.durationSec,
        row.startAt,
        row.channelName,
    ]);
};
