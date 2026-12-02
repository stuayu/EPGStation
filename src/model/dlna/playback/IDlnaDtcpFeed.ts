import type { DlnaTimeRange } from '../sidecar/DlnaSidecarProtocol';
import type * as http from 'node:http';

/** DTCP-IP 再生の対象 (ブラウザから受けた ID をそのまま渡す。機器 URL は含めない) */
export interface DlnaDtcpFeedTarget {
    deviceId: number;
    itemId: number;
    /** 1 始まり */
    resourceIndex: number;
    /** 機器が広告した MIME 型 (video/* のときだけ応答に使う) */
    mimeType: string | null;
    /** 再生する時間範囲。省略・null は先頭から全体 (HTTP の Range ではなく DLNA の TimeSeekRange) */
    timeRange?: DlnaTimeRange | null;
}

/**
 * DTCP-IP の復号データを利用者の応答へ中継する (Service 側)。
 * sidecar は 127.0.0.1 の 1 回限りの受け口へ接続して復号データを送る。受け口は接続を 1 本受けたら閉じる。
 */
export default interface IDlnaDtcpFeed {
    /**
     * 再生を開始して応答へ流す。HEAD は再生を始めず、ヘッダーだけ返す。
     * @param req 利用者の要求
     * @param res 利用者への応答
     * @param target 対象の録画
     * @return Promise<void>
     */
    serve(req: http.IncomingMessage, res: http.ServerResponse, target: DlnaDtcpFeedTarget): Promise<void>;
}
