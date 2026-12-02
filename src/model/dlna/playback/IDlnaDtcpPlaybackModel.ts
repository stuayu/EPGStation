import type { DlnaTimeRange } from '../sidecar/DlnaSidecarProtocol';

/**
 * DTCP-IP の録画を再生するための開始要求 (Service → Operator の IPC)。
 * 機器 URL は含めない。Operator が deviceId・itemId・resourceIndex から DB と sidecar で解決する。
 */
export interface DlnaDtcpPlaybackStartOption {
    /** Service が採番する再生 ID (UUID) */
    playbackId: string;
    deviceId: number;
    itemId: number;
    /** 1 始まり */
    resourceIndex: number;
    /** Service が 127.0.0.1 で待つ受け口のポート */
    feedPort: number;
    /** 受け口へ 1 回だけ送る 64 文字の 16 進トークン */
    feedToken: string;
    /** 再生する時間範囲 (ミリ秒)。省略・null は先頭から全体。機器が時間シークを広告する版だけに指定できる */
    timeRange?: DlnaTimeRange | null;
}

/**
 * DTCP-IP の再生セッション (Operator 側)。sidecar に復号と受け口への送信を依頼し、終了を管理する。
 * セッションは転送ジョブ (永続化) とは別で、メモリだけに持つ。Move / FINALIZE / COMPLETE は呼ばない。
 */
export default interface IDlnaDtcpPlaybackModel {
    /**
     * 再生を開始する。sidecar が受け口へ接続して復号を始めたら解決する。
     * @param option: DlnaDtcpPlaybackStartOption
     * @return Promise<void>
     */
    start(option: DlnaDtcpPlaybackStartOption): Promise<void>;

    /**
     * 再生を止める。sidecar 側のストリームを取り消す。
     * @param playbackId: string
     * @return Promise<boolean> 対象の再生が存在して止めたら true
     */
    stop(playbackId: string): Promise<boolean>;
}
