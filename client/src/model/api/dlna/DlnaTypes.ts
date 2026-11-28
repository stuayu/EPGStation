/**
 * DLNA 機器のコンテンツを画面で扱う型。
 * api.d.ts の DlnaItem は metadata / protection / resources を Record / unknown で返すため、
 * 画面はこの型へ変換 (DlnaItemUtil.parseDlnaItem) してから使う。
 * 形は src/model/dlna/sync/DlnaCacheMapper.ts (保存時の要約) と一致させること。
 */

/** 残りコピー回数。null = 不明 (機器が返さない・非対応) */
export interface DlnaCopyProtection {
    copyCount: number | null;
    known: boolean;
    /** 取得元 (metadata / protocol_info / http_header / pcp_header)。取得できなければ空文字 */
    source: string;
}

/** 録画 (item) とフォルダ (container) の metadata 要約 */
export interface DlnaItemMetadata {
    referenceId: string | null;
    date: string | null;
    writeStatus: string | null;
    isBroadcast: boolean;
    isProtected: boolean;
    isMoveSupported: boolean;
    isTransactionMoveSupported: boolean;
    childCount: number | null;
}

/** 配信リソース (画質ごとの版) の要約。URL は含まれない */
export interface DlnaResourceSummary {
    /** 録画内の添字 (1 始まり)。転送の resourceIndex に使う */
    index: number;
    protocolInfo: string;
    isDtcp: boolean;
    /** 原本画質か。null = 確認できない */
    isOriginal: boolean | null;
    isConverted: boolean;
    qualityLabel: string | null;
    durationMs: number | null;
    resolution: string | null;
    videoCodec: string | null;
    bitrate: number | null;
    sizeBytes: number | null;
    cleartextSizeBytes: number | null;
}

/** 画面で使うコンテンツ 1 件 (フォルダまたは録画) */
export interface DlnaItemView {
    id: number;
    deviceId: number;
    objectId: string;
    parentId: string;
    kind: 'container' | 'item';
    title: string;
    upnpClass: string | null;
    metadata: DlnaItemMetadata;
    protection: DlnaCopyProtection | null;
    resources: DlnaResourceSummary[];
    durationSec: number | null;
    startAt: number | null;
    channelName: string | null;
    stale: boolean;
    updatedAt: number;
}

/** 画面で使うコンテンツの 1 ページ */
export interface DlnaItemPageView {
    total: number;
    items: DlnaItemView[];
}
