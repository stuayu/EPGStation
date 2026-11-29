import IDtcpCredentialProfileDB from '../../db/IDtcpCredentialProfileDB';
import { Request, Response } from 'express';
import IAuthModel from '../../auth/IAuthModel';
import { SESSION_COOKIE_NAME } from '../../auth/SessionCookie';
import { readCookie } from '../../auth/SessionToken';
import container from '../../ModelContainer';
import ISecretCrypto from '../../security/ISecretCrypto';
import * as api from '../../service/api';
import DtcpCredentialApiModel from './DtcpCredentialApiModel';
import { resolveDtcpCredentialActor } from './DtcpCredentialActor';
import DtcpCredentialAuditModel from './DtcpCredentialAuditModel';

/** API 実装の依存を既存コンテナから取得する。専用 DI 登録は統合作業で行う */
export const getDtcpRequestContext = async (req: Request) => {
    const auth = container.get<IAuthModel>('IAuthModel');
    const actor = await resolveDtcpCredentialActor(auth, readCookie(req.headers.cookie, SESSION_COOKIE_NAME));
    const model = new DtcpCredentialApiModel(
        container.get<IDtcpCredentialProfileDB>('IDtcpCredentialProfileDB'),
        container.get<ISecretCrypto>('ISecretCrypto'),
        new DtcpCredentialAuditModel(),
        auth,
    );
    return { model, actor };
};
/** 入力・復号エラーを外部へ漏らさない */
export const respondDtcpError = (res: Response, error: unknown): void => {
    const code = error instanceof Error ? error.message : '';
    const badRequestCodes = new Set([
        'InvalidRequestBody',
        'DtcpCertificateFormatIsInvalid',
        'DtcpPrivateKeyFormatIsInvalid',
        'DtcpCertificateIsInvalid',
        'DtcpCertificateSignatureIsInvalid',
        'DtcpCertificatePublicKeyIsInvalid',
        'DtcpPrivateKeyIsOutOfRange',
        'DtcpPrivateKeyDoesNotMatchCertificate',
        'DtcpCredentialBackupIsInvalid',
    ]);
    const status =
        code === 'Unauthorized' || code === 'InvalidCredentials'
            ? 401
            : code === 'Forbidden'
              ? 403
              : code === 'DtcpCredentialNotFound'
                ? 404
                : badRequestCodes.has(code)
                  ? 400
                  : 500;
    api.responseError(res, { code: status, message: status === 500 ? 'DtcpCredentialOperationFailed' : code });
};
