import type { DlnaResource } from '../sidecar/DlnaSidecarProtocol';
import type { DlnaPlaybackAvailability, DlnaPlaybackResourceInfo, DlnaPlaybackStatus } from '../sync/IDlnaSyncModel';

/**
 * リソースを再生経路へ振り分けた結果。
 * - http: 機器の URL を HTTP 中継する (非保護)
 * - dtcp: DTCP-IP のストリームを sidecar で復号して中継する (保護)
 * - unsupported: DTCP2 など、対応していない保護方式
 * - dtcp-no-credentials: DTCP-IP だが認証情報が未設定
 */
export type DlnaResourceRoute = 'http' | 'dtcp' | 'unsupported' | 'dtcp-no-credentials';

/**
 * DTCP-IP 以外の保護方式 (DTCP2 など) を表す protocolInfo かを判定する。
 * pydtcpip の is_dtcp は application/x-dtcp1 だけを DTCP-IP とみなす。
 * 追加パラメータ (DTCP.COM_FLAGS 等) は見ない。非保護の版にも現れうるため、プロトコル名と MIME 型だけで判断する。
 * @param resource: DlnaResource
 * @return boolean
 */
const isOtherProtection = (resource: DlnaResource): boolean => {
    if (resource.isDtcp === true) return false;
    const [protocol = '', , mime = ''] = (resource.protocolInfo ?? '').split(':');
    return /dtcp/i.test(protocol) || /dtcp/i.test(mime);
};

/**
 * リソースの再生経路を決める。move-only は呼び出し側で除外すること。
 * @param resource: DlnaResource
 * @param credentialsConfigured: boolean DTCP-IP の認証情報が設定されているか
 * @return DlnaResourceRoute
 */
export const resolveResourceRoute = (resource: DlnaResource, credentialsConfigured: boolean): DlnaResourceRoute => {
    if (isOtherProtection(resource)) return 'unsupported';
    if (resource.isDtcp === true) return credentialsConfigured ? 'dtcp' : 'dtcp-no-credentials';
    return 'http';
};

/**
 * 再生候補から外すリソースか (move-only は Move 専用で、再生には使えない)。
 * @param resource: DlnaResource
 * @return boolean
 */
export const isPlaybackExcluded = (resource: DlnaResource): boolean => resource.isMoveOnly === true;

/**
 * HTTP の MIME 型が動画として扱えるものか (protocolInfo の 3 番目の項目)
 * @param protocolInfo: string
 * @return boolean
 */
const hasVideoMime = (protocolInfo: string): boolean => {
    const mime = protocolInfo.split(':')[2] ?? '';
    return /^video\/[^\s;]+/i.test(mime.trim());
};

/**
 * API へ返す動画 MIME 型。DLNA protocolInfo から有効な type/subtype だけを公開する。
 * DTCP-IP の版は 3 番目の項目が application/x-dtcp1;DTCP1HOST=...;CONTENTFORMAT="video/vnd.dlna.mpeg-tts" の形で、
 * 動画の型は CONTENTFORMAT の中にある。取り出さないと画面が通常の動画として <video> へ渡し、MPEG-TS を再生できない
 * (DMR-BRW560 の実機確認で判明)。機器の IP・ポートは含めない。
 * @param protocolInfo: string
 * @return string | null 動画でない・不正な値は null
 */
export const videoMimeFromProtocolInfo = (protocolInfo: string): string | null => {
    const mime = protocolInfo.split(':')[2]?.trim() ?? '';
    if (/^video\/[a-z0-9.+-]+$/i.test(mime)) return mime.toLowerCase();
    const contentFormat = /(?:^|[;:])\s*CONTENTFORMAT\s*=\s*"?(video\/[a-z0-9.+-]+)"?\s*(?:[;:]|$)/i.exec(protocolInfo);

    return contentFormat === null ? null : contentFormat[1].toLowerCase();
};

/**
 * DLNA.ORG_OP の先頭 1 文字 (time seek) が 1 のときだけ時間シークを対応とみなす。
 * 機器が広告しない・読めないときは false (HTTP の Byte Range とは区別する)。
 * @param protocolInfo: string
 * @return boolean
 */
export const supportsTimeSeekFromProtocolInfo = (protocolInfo: string): boolean => {
    const parameters = protocolInfo.split(':').slice(3).join(':');
    const match = /(?:^|;)\s*DLNA\.ORG_OP\s*=\s*([01]{2})\b/i.exec(parameters);
    return match !== null && match[1][0] === '1';
};

/**
 * 再生候補のリソース情報を API の形にする。
 * @param resource: DlnaResource
 * @return DlnaPlaybackResourceInfo
 */
const toResourceInfo = (resource: DlnaResource): DlnaPlaybackResourceInfo => ({
    index: resource.index,
    label: resource.qualityLabel ?? resource.resolution ?? `版 ${resource.index}`,
    isOriginal: resource.isOriginal ?? null,
    isConverted: resource.isConverted ?? null,
    isMoveOnly: false,
    isDtcp: resource.isDtcp === true,
    mimeType: videoMimeFromProtocolInfo(resource.protocolInfo ?? ''),
    durationMs: resource.durationMs ?? null,
    resolution: resource.resolution ?? null,
    videoCodec:
        typeof resource.videoCodec === 'string' && resource.videoCodec.trim() !== ''
            ? resource.videoCodec.trim()
            : null,
    supportsTimeSeek: supportsTimeSeekFromProtocolInfo(resource.protocolInfo ?? ''),
});

/** 状態ごとの利用者向けの説明 (null は説明不要) */
const REASON: Record<DlnaPlaybackStatus, string | null> = {
    available: null,
    unconfirmed: '再生できるかを実機で確認できていない版です',
    'no-resource': '再生できる版がありません',
    'device-offline': '機器がオフラインのため再生できません',
    stale: '機器から録画が消えているため再生できません',
    'no-credentials': 'DTCP-IP の認証情報が未設定のため、保護された録画を再生できません',
    'sidecar-unavailable': 'DLNA の通信用プロセスが利用できません',
    'not-authorized': '再生する権限がありません',
    'unsupported-protection': 'この保護方式には対応していません',
};

/** 判定の入力 */
export interface DlnaPlaybackAvailabilityInput {
    /** 機器がオンラインか */
    deviceOnline: boolean;
    /** 項目が最新の同期で消えていないか (stale でないこと) */
    itemStale: boolean;
    /** DLNA 有効かつ sidecar が動いているか */
    sidecarAvailable: boolean;
    /** DTCP-IP の認証情報が設定されているか */
    credentialsConfigured: boolean;
    /** 利用者にこの機能を使う権限があるか (API は管理者限定。権限の無い場合の状態を表すための入力) */
    accessAllowed: boolean;
    /** sidecar から得た項目の情報。項目の取得に失敗したときは null、フォルダ等の録画でないときは isItem が false */
    metadata: { isItem: boolean; resources: DlnaResource[] } | null;
}

/**
 * 再生可否を決める純粋関数。I/O を行わない。
 * 判定の順は、権限 → 項目の状態 → 機器の状態 → sidecar → 版の有無 → 保護方式。
 * 再生は保護の有無で拒否しない。DTCP-IP は認証情報があれば再生候補にし、未検証のため unconfirmed とする。
 * @param input: DlnaPlaybackAvailabilityInput
 * @return DlnaPlaybackAvailability
 */
export const resolvePlaybackAvailability = (input: DlnaPlaybackAvailabilityInput): DlnaPlaybackAvailability => {
    const finish = (status: DlnaPlaybackStatus, resources: DlnaPlaybackResourceInfo[] = []) => ({
        status,
        reason: REASON[status],
        resources,
    });
    if (input.accessAllowed === false) return finish('not-authorized');
    if (input.itemStale) return finish('stale');
    if (!input.deviceOnline) return finish('device-offline');
    if (!input.sidecarAvailable || input.metadata === null) return finish('sidecar-unavailable');
    if (!input.metadata.isItem) return finish('no-resource');

    const playable = input.metadata.resources.filter(resource => !isPlaybackExcluded(resource));
    const routed = playable.map(resource => ({
        resource,
        route: resolveResourceRoute(resource, input.credentialsConfigured),
    }));
    // 候補は再生に使える経路だけ。DTCP2 などの未対応方式は一覧にも出さない
    const candidates = routed.filter(({ route }) => route === 'http' || route === 'dtcp');
    if (candidates.length === 0) {
        if (routed.some(({ route }) => route === 'unsupported')) return finish('unsupported-protection');
        if (routed.some(({ route }) => route === 'dtcp-no-credentials')) return finish('no-credentials');
        return finish('no-resource');
    }
    const resources = candidates.map(({ resource }) => toResourceInfo(resource));
    // 動画の MIME が確認できる HTTP の版があるときだけ available。DTCP-IP は実機未検証のため unconfirmed
    const hasConfirmedHttp = candidates.some(
        ({ resource, route }) => route === 'http' && hasVideoMime(resource.protocolInfo ?? ''),
    );
    return finish(hasConfirmedHttp ? 'available' : 'unconfirmed', resources);
};
