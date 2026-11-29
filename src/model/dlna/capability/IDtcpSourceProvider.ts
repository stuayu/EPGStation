/** 保護コンテンツの送信要求 (EPGStation → 機器) */
export interface DtcpSourceSendRequest {
    /** 送信する録画ファイルの絶対パス。ログへ出さない */
    sourceFilePath: string;
    /** 送信先機器の記述 URL */
    location: string;
    /** 送信先の保存先 (ContentDirectory の objectId) */
    destinationObjectId: string;
}

/** 保護コンテンツの送信結果 */
export interface DtcpSourceSendResult {
    /** 送信したバイト数 */
    bytes: number;
}

/**
 * 認可済み DTCP-IP Source 実装の差し込み口。
 * pydtcpip は受信 (Sink) 専用で Source 実装が無いため、現時点でこの interface の実装は無い。
 * 実装が入るまで DlnaCapability は dtcpSource を false (理由付き) で返す。
 */
export default interface IDtcpSourceProvider {
    /** 実装名 (ログ・画面表示用) */
    readonly providerName: string;

    /**
     * 送信できる状態か (認可・認証情報・機器の準備が揃っているか)
     * @return boolean
     */
    isAvailable(): boolean;

    /**
     * 保護コンテンツを機器へ送信する
     * @param request: DtcpSourceSendRequest
     * @return Promise<DtcpSourceSendResult>
     */
    sendProtectedContent(request: DtcpSourceSendRequest): Promise<DtcpSourceSendResult>;
}
