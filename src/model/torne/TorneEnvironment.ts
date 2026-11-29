import type IConfigFile from '../IConfigFile';
import type ISecretCrypto from '../security/ISecretCrypto';
import type { TorneClientOptions } from './ITorneClient';

/**
 * 環境変数を優先し、設定から読む資格情報は利用直前に復号する。
 * @param env 環境変数
 * @param config トル数連携設定
 * @param crypto 保存済み資格情報の復号
 * @return 無効の場合、または認証情報が揃っていない場合は null
 */
export function resolveTorneClientOptions(
    env: NodeJS.ProcessEnv = process.env,
    config?: IConfigFile['torne'],
    crypto?: Pick<ISecretCrypto, 'isEncrypted' | 'decrypt'>,
): TorneClientOptions | null {
    const enabled = env.EPGSTATION_TORU_ENABLED ?? String(config?.enabled ?? true);
    if (enabled !== 'true') return null;

    const credential = (envName: string, key: keyof NonNullable<IConfigFile['torne']>): string => {
        const value = env[envName] ?? config?.[key];
        if (typeof value !== 'string') return '';
        return env[envName] === undefined && crypto?.isEncrypted(value) ? crypto.decrypt(value) : value;
    };
    try {
        const credentials = {
            username: credential('EPGSTATION_TORNE_USERNAME', 'username'),
            password: credential('EPGSTATION_TORNE_PASSWORD', 'password'),
            mobileIdAuth: credential('EPGSTATION_TORNE_MOBILE_ID_AUTH', 'mobileIdAuth'),
            userId: credential('EPGSTATION_TORNE_USER_ID', 'userId'),
            deviceId: credential('EPGSTATION_TORNE_DEVICE_ID', 'deviceId'),
            version: credential('EPGSTATION_TORNE_VERSION', 'version'),
        };
        if (Object.values(credentials).some(value => value.trim().length === 0)) return null;
        return { credentials, timeoutMs: 10_000 };
    } catch {
        // 鍵の変更や破損で復号できなくてもサーバーの起動・録画を続ける。
        return null;
    }
}

export function isTorneEnabled(
    env?: NodeJS.ProcessEnv,
    config?: IConfigFile['torne'],
    crypto?: Pick<ISecretCrypto, 'isEncrypted' | 'decrypt'>,
): boolean {
    return resolveTorneClientOptions(env, config, crypto) !== null;
}
