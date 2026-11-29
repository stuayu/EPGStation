/**
 * DLNA 機器のコンテンツを画面で扱う型。
 * api.d.ts の DlnaItem は metadata / protection / resources を Record / unknown で返すため、
 * 画面はこの型へ変換 (DlnaItemUtil.parseDlnaItem) してから使う。
 * 形は src/model/dlna/sync/DlnaCacheMapper.ts (保存時の要約) と一致させること。
 */
import type * as apid from '../../../../../api';

/** 残りコピー回数。null = 不明 (機器が返さない・非対応) */
export interface DlnaCopyProtection {
    copyCount: number | null;
    known: boolean;
    /** 取得元 (metadata / protocol_info / http_header / pcp_header)。取得できなければ空文字 */
    source: string;
}

/**
 * 機能 (Move など) の対応状況の三値。
 * - supported: 機器が対応と示した
 * - unsupported: 機器が非対応と示した (拒否の根拠になる)
 * - unknown: 機器が広告しなかった・旧キャッシュ。非対応とは限らないため拒否しない
 */
export type DlnaSupportStatus = 'supported' | 'unsupported' | 'unknown';

/** 機能の対応状況。source は取得元 (unknown のときは null) */
export interface DlnaSupportValue {
    status: DlnaSupportStatus;
    source: string | null;
}

/** 録画 (item) とフォルダ (container) の metadata 要約 */
export interface DlnaItemMetadata {
    referenceId: string | null;
    date: string | null;
    writeStatus: string | null;
    isBroadcast: boolean;
    isProtected: boolean;
    /** 旧フィールド (moveSupport が supported のときだけ true)。判定には moveSupport を使う */
    isMoveSupported: boolean;
    /** 旧フィールド (transactionMoveSupport が supported のときだけ true) */
    isTransactionMoveSupported: boolean;
    /** Move 対応の三値。新キーが無い旧キャッシュは unknown */
    moveSupport: DlnaSupportValue;
    /** transaction Move 対応の三値。新キーが無い旧キャッシュは unknown */
    transactionMoveSupport: DlnaSupportValue;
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
    /** 変換版か。不明は false 扱い (表示の既定) */
    isConverted: boolean;
    /** 移動専用の版か。版の情報が無いときは null */
    isMoveOnly: boolean | null;
    /** 版の種別 (main / mobile)。無いときは null */
    variantKind: string | null;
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

/** 再生可否の状態 (サーバ判定の結果をそのまま使う。UI で再判定しない) */
export type DlnaPlaybackStatus = apid.DlnaPlaybackStatus;

/** 再生候補の版 (移動専用の版は含まれない) */
export type DlnaPlaybackResourceInfo = apid.DlnaPlaybackResourceInfo;

/** 再生可否の応答 (GET /api/dlna/devices/{deviceId}/items/{itemId}/playback) */
export type DlnaPlaybackAvailability = apid.DlnaPlaybackAvailability;
