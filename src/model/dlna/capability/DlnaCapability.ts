import IDtcpSourceProvider from './IDtcpSourceProvider';

/** capability が使えない理由の種類 (画面・API で分岐に使う) */
export type DlnaCapabilityReasonCode =
    'SIDECAR_NOT_RUNNING' | 'CREDENTIALS_MISSING' | 'SOURCE_NOT_IMPLEMENTED' | 'SOURCE_PROVIDER_UNAVAILABLE';

/** capability が false のときの理由 (利用者へ表示する説明つき) */
export interface DlnaCapabilityReason {
    code: DlnaCapabilityReasonCode;
    message: string;
}

/** capability を決める入力。秘密の中身は受け取らない */
export interface DlnaCapabilityInput {
    /** sidecar が起動していて、停止要求が無いか */
    sidecarRunning: boolean;
    /** DTCP-IP の認証情報 (機器証明書・秘密鍵) が保存されているか。内容は見ない */
    dtcpCredentialsConfigured: boolean;
    /** 認可済み Source 実装。無ければ null */
    dtcpSourceProvider: IDtcpSourceProvider | null;
}

/**
 * DLNA 機能の capability。true なら実行できる、false なら reason に理由を持つ。
 * dtcpSink = 保護コンテンツの受信 (Move / ストリーム)。dtcpSource = 保護コンテンツの送信 (EPGStation → 機器)。
 */
export interface DlnaCapability {
    dtcpSink: boolean;
    dtcpSinkReason: DlnaCapabilityReason | null;
    dtcpSource: boolean;
    dtcpSourceReason: DlnaCapabilityReason | null;
}

const SINK_SIDECAR_NOT_RUNNING: DlnaCapabilityReason = {
    code: 'SIDECAR_NOT_RUNNING',
    message: 'DLNA sidecar が起動していないため、保護コンテンツを受信できません',
};

const SINK_CREDENTIALS_MISSING: DlnaCapabilityReason = {
    code: 'CREDENTIALS_MISSING',
    message: 'DTCP-IP の認証情報が設定されていないため、保護コンテンツを受信できません',
};

const SOURCE_NOT_IMPLEMENTED: DlnaCapabilityReason = {
    code: 'SOURCE_NOT_IMPLEMENTED',
    message: 'EPGStation から機器への保護コンテンツの送信は未実装です (pydtcpip は受信専用で、送信の実装がありません)',
};

const SOURCE_PROVIDER_UNAVAILABLE: DlnaCapabilityReason = {
    code: 'SOURCE_PROVIDER_UNAVAILABLE',
    message: '認可済みの送信用実装が利用できないため、保護コンテンツを送信できません',
};

/**
 * 入力から DLNA の capability を決める純粋関数。I/O・ログを行わない。
 * 送信用の認可済み実装が無いとき、保護コンテンツの送信は不可 (dtcpSource: false) で理由を返す。
 * @param input: DlnaCapabilityInput
 * @return DlnaCapability
 */
export const resolveDlnaCapability = (input: DlnaCapabilityInput): DlnaCapability => {
    let dtcpSinkReason: DlnaCapabilityReason | null = null;
    if (input.sidecarRunning === false) {
        dtcpSinkReason = SINK_SIDECAR_NOT_RUNNING;
    } else if (input.dtcpCredentialsConfigured === false) {
        dtcpSinkReason = SINK_CREDENTIALS_MISSING;
    }

    let dtcpSourceReason: DlnaCapabilityReason | null = null;
    if (input.dtcpSourceProvider === null) {
        dtcpSourceReason = SOURCE_NOT_IMPLEMENTED;
    } else if (input.dtcpSourceProvider.isAvailable() === false) {
        dtcpSourceReason = SOURCE_PROVIDER_UNAVAILABLE;
    }

    return {
        dtcpSink: dtcpSinkReason === null,
        dtcpSinkReason,
        dtcpSource: dtcpSourceReason === null,
        dtcpSourceReason,
    };
};
