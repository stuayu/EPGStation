/**
 * 転送ジョブの画面用の型。API の型 (ジョブ・詳細・事前確認・受信状態・進捗) は api.d.ts の apid.* をそのまま使う。
 * ここに置くのは画面だけが持つ値と、事前確認の部品の別名だけ。
 */
import type * as apid from '../../../../../api';

/** 画面で使うジョブ。Socket.IO の進捗で書き換える速度 (バイト / 秒) を持つ。それ以外は apid.TransferJob と同じ */
export type TransferJobView = apid.TransferJob & { bytesPerSec: number | null };

/** ジョブの詳細 (apid.TransferJobDetail)。状態クラスの既存の import を保つための別名 */
export type TransferJobDetail = apid.TransferJobDetail;

/** 進捗通知 (apid.TransferProgressEvent)。状態クラスの既存の import を保つための別名 */
export type TransferProgressPayload = apid.TransferProgressEvent;

/** 事前確認の 1 件 (apid.TransferPreviewResult の items の要素) */
export type TransferPreviewItem = apid.TransferPreviewResult['items'][number];

/** 事前確認の警告コード (サーバの TransferWarningCode と同じ値) */
export type TransferWarningCode = TransferPreviewItem['warnings'][number];

/** 事前確認で作成を拒否する理由のコード (サーバの TransferRejectCode と同じ値) */
export type TransferRejectCode = TransferPreviewItem['rejects'][number];

/**
 * 一覧の取得条件 (GET /api/transfers)。states は null で絞り込みなし。
 * 複数の状態は state を繰り返して送る (TransferApiModel が組み立てる)
 */
export interface TransferJobQuery {
    states: apid.TransferState[] | null;
    offset: number;
    limit: number;
}
