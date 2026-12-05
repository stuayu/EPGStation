import type { Readable } from 'node:stream';

/**
 * 外部機器 (DLNA) の録画を、サーバー側のエンコード (画質選択・HLS・M2TS-LL) の入力として開くための口。
 * 配信のためにその場で ffmpeg へ流すだけで、復号したデータをファイルに保存しない
 * (保護された録画の保存は、機器が許す移動 (コピー消費) の経路だけで行う)。
 */
export interface ExternalStreamSource {
    /**
     * 入力データを開く。呼び出しごとに機器へ新しい接続を張る。destroy すると機器への接続・復号を止める。
     * @param startMs 開始位置 (ミリ秒)。時間シークに対応した版だけ。null は先頭から
     */
    open(startMs: number | null): Promise<Readable>;
    /** 機器が広告した長さ (秒)。不明は null */
    durationSec: number | null;
    /** 機器が時間シーク (開始位置の指定) を広告しているか */
    supportsTimeSeek: boolean;
    /** DTCP-IP で保護された録画か */
    isProtected: boolean;
}

export interface IExternalStreamSourceFactory {
    /**
     * 配信の入力を作る。
     * @param deviceId 機器 ID
     * @param itemId 録画 ID
     * @param resourceIndex 版の番号 (1 始まり)
     * @param serviceId 全サービスの録画から再生するサービス (TS の program_number)。省略は変換せず全体
     * @throws ExternalSourceNotFound / ExternalSourceUnavailable / ExternalSourceBadGateway
     */
    create(
        deviceId: number,
        itemId: number,
        resourceIndex: number,
        serviceId?: number | null,
    ): Promise<ExternalStreamSource>;
}

export default IExternalStreamSourceFactory;
