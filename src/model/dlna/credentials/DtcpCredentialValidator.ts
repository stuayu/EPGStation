import { createHash } from 'crypto';
import { decodePublicKey, derivePublicPoint, encodePublicKey, verifyEcdsaSha1 } from './DtcpEcdsa';

/**
 * DTCP-IP の機器証明書・秘密鍵の形式検査と整合性検証 (純粋関数)。
 *
 * pydtcpip の `DeviceCredentials` (`pydtcpip/dtcp/crypto.py`) と同じ判定を行う。
 * - 証明書: 88 バイト、先頭が種別 1、世代ビットが 1 以下。先頭 48 バイトの署名を DTLA 公開鍵のいずれかで検証する
 * - 機器公開鍵 (証明書 [8:48]) が曲線上の有効な点であること
 * - 秘密鍵: 20 バイト、1 <= d < n、d*G が証明書の機器公開鍵と一致すること
 *
 * エラーは固定のコードだけを返し、入力値 (16 進文字列・バイト列) をメッセージへ含めない。
 */

/** 証明書の生バイト長 (DTCP baseline certificate) */
export const DTCP_CERTIFICATE_BYTES = 88;
/** 秘密鍵の生バイト長 */
export const DTCP_PRIVATE_KEY_BYTES = 20;

// DTLA (Digital Transmission Licensing Administrator) の公開鍵。証明書と SRM の署名検証に使う。
// pydtcpip の `_AUTHORITY_KEYS` と同じ値。秘密ではなく、どちらか一方で署名が検証できれば有効とみなす。
const DTLA_PUBLIC_KEY_HEX: readonly string[] = [
    '6e6e94c45dbedd467e42b789cce95cd19abcc2cc35d26bc0dff1dfeb2857088e052c5d9b2b339ad5',
    '23b8461648aa748babae9d9bd905c7ab40ea8efa743f1b3bb1fc17fbb952ad4f84f1f39a886a59b7',
];

/** 検証に使う権限の公開鍵 (既定は DTLA の公開鍵)。テストでは試験用の権限鍵を差し替える */
export const DTCP_DEFAULT_AUTHORITY_PUBLIC_KEYS: readonly Buffer[] = DTLA_PUBLIC_KEY_HEX.map(hex =>
    Buffer.from(hex, 'hex'),
);

/** 検証で返す値の形式エラー・整合性エラーのコード */
export type DtcpCredentialErrorCode =
    | 'DtcpCertificateFormatIsInvalid'
    | 'DtcpPrivateKeyFormatIsInvalid'
    | 'DtcpCertificateIsInvalid'
    | 'DtcpCertificateSignatureIsInvalid'
    | 'DtcpCertificatePublicKeyIsInvalid'
    | 'DtcpPrivateKeyIsOutOfRange'
    | 'DtcpPrivateKeyDoesNotMatchCertificate';

/** 検証を通過した認証情報 (バイト列と表示用の公開情報) */
export interface DtcpCredentialMaterial {
    certificate: Buffer;
    privateKey: Buffer;
    /** 証明書の機器 ID (8 bit ずつ 5 バイト) を 16 進大文字 10 桁で表したもの */
    deviceId: string;
    /** 証明書の SHA-256 の先頭 16 文字 (小文字の 16 進) */
    certificateFingerprint: string;
}

/**
 * 検証失敗を表す例外。message は固定のコードのみで、入力値を含まない
 */
export class DtcpCredentialValidationError extends Error {
    constructor(public readonly code: DtcpCredentialErrorCode) {
        super(code);
        this.name = 'DtcpCredentialValidationError';
    }
}

/**
 * 空白 (改行・タブを含む) を取り除いて 16 進文字列を正規化し、期待する長さのバイト列にする
 * @param value: unknown 入力値
 * @param byteLength: number 期待するバイト数
 * @param errorCode: DtcpCredentialErrorCode 形式が不正なときのコード
 * @return Buffer
 */
export const parseHexCredential = (value: unknown, byteLength: number, errorCode: DtcpCredentialErrorCode): Buffer => {
    if (typeof value !== 'string') throw new DtcpCredentialValidationError(errorCode);
    const compact = value.replace(/\s+/gu, '');
    if (compact.length !== byteLength * 2 || /^[0-9a-fA-F]+$/u.test(compact) === false) {
        throw new DtcpCredentialValidationError(errorCode);
    }

    return Buffer.from(compact, 'hex');
};

/**
 * 証明書の SHA-256 から表示用の指紋 (先頭 16 文字) を作る
 * @param certificate: Buffer
 * @return string
 */
export const calculateCertificateFingerprint = (certificate: Buffer): string => {
    return createHash('sha256').update(certificate).digest('hex').slice(0, 16);
};

/**
 * 証明書の機器 ID (5 バイト) を表示用の 16 進文字列にする
 * @param certificate: Buffer
 * @return string
 */
export const extractDeviceId = (certificate: Buffer): string => {
    return certificate.subarray(3, 8).toString('hex').toUpperCase();
};

/**
 * 機器証明書と秘密鍵を検証する。形式・署名・鍵の一致のいずれかに失敗すると例外を投げる
 * @param input: { certificate: unknown; privateKey: unknown } 16 進文字列 (空白を含んでよい)
 * @param authorityPublicKeys: readonly Buffer[] 署名検証に使う権限の公開鍵 (x||y 40 バイト)
 * @return DtcpCredentialMaterial
 */
export const validateDtcpCredentials = (
    input: { certificate: unknown; privateKey: unknown },
    authorityPublicKeys: readonly Buffer[] = DTCP_DEFAULT_AUTHORITY_PUBLIC_KEYS,
): DtcpCredentialMaterial => {
    const certificate = parseHexCredential(input.certificate, DTCP_CERTIFICATE_BYTES, 'DtcpCertificateFormatIsInvalid');
    const privateKey = parseHexCredential(input.privateKey, DTCP_PRIVATE_KEY_BYTES, 'DtcpPrivateKeyFormatIsInvalid');

    // 種別 1 (baseline) で、世代ビットは 1 以下 (上位 4 bit) のみ受け付ける
    if (certificate[0] !== 1 || certificate[1] >> 4 > 1) {
        throw new DtcpCredentialValidationError('DtcpCertificateIsInvalid');
    }

    // 証明書の先頭 48 バイトを権限鍵のどれかで検証する
    const signed = certificate.subarray(0, 48);
    const signature = certificate.subarray(48, DTCP_CERTIFICATE_BYTES);
    const signatureOk = authorityPublicKeys.some(raw => {
        const point = decodePublicKey(raw);
        return point !== null && verifyEcdsaSha1(point, signed, signature);
    });
    if (signatureOk === false) throw new DtcpCredentialValidationError('DtcpCertificateSignatureIsInvalid');

    const devicePoint = decodePublicKey(certificate.subarray(8, 48));
    if (devicePoint === null) throw new DtcpCredentialValidationError('DtcpCertificatePublicKeyIsInvalid');

    const derived = derivePublicPoint(privateKey);
    if (derived === null) throw new DtcpCredentialValidationError('DtcpPrivateKeyIsOutOfRange');
    if (encodePublicKey(derived).equals(encodePublicKey(devicePoint)) === false) {
        throw new DtcpCredentialValidationError('DtcpPrivateKeyDoesNotMatchCertificate');
    }

    return {
        certificate,
        privateKey,
        deviceId: extractDeviceId(certificate),
        certificateFingerprint: calculateCertificateFingerprint(certificate),
    };
};

/**
 * 例外が検証失敗 (利用者の入力の問題) か
 * @param error: unknown
 * @return boolean
 */
export const isDtcpCredentialValidationError = (error: unknown): error is DtcpCredentialValidationError => {
    return error instanceof DtcpCredentialValidationError;
};
