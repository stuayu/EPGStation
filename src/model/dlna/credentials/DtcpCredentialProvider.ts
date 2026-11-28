import { inject, injectable } from 'inversify';
import IDtcpCredentialProfileDB from '../../db/IDtcpCredentialProfileDB';
import ISecretCrypto from '../../security/ISecretCrypto';
import IDtcpCredentialProvider from './IDtcpCredentialProvider';
import { validateDtcpCredentials } from './DtcpCredentialValidator';

/**
 * 有効な DTCP-IP プロファイルを復号して sidecar 向けの環境変数を作る。
 * 取り出すたびに形式と整合性を検証する (DB の値が壊れていたり別鍵で暗号化されていたりしたら、
 * sidecar へ渡さず失敗させる)。プロファイルの変更は sidecar の次回起動から反映される
 */
@injectable()
export default class DtcpCredentialProvider implements IDtcpCredentialProvider {
    // 例外文言に値を含めないための固定コード
    private static readonly ERROR_CODE = 'DtcpCredentialIsInvalid';

    constructor(
        @inject('IDtcpCredentialProfileDB') private readonly profileDB: IDtcpCredentialProfileDB,
        @inject('ISecretCrypto') private readonly crypto: ISecretCrypto,
    ) {}

    public async getActiveCredentialsEnv(): Promise<Record<string, string> | null> {
        const active = await this.profileDB.findActive();
        if (active === null) return null;

        try {
            const certificate = this.crypto.decrypt(active.certificateEnc);
            const privateKey = this.crypto.decrypt(active.privateKeyEnc);
            const material = validateDtcpCredentials({ certificate, privateKey });

            return {
                PYDTCPIP_CERTIFICATE: material.certificate.toString('hex'),
                PYDTCPIP_PRIVATE_KEY: material.privateKey.toString('hex'),
            };
        } catch {
            // 原因の詳細は値を含み得るため捨て、固定のコードだけを投げる
            throw new Error(DtcpCredentialProvider.ERROR_CODE);
        }
    }
}
