import type IConfigFile from '../IConfigFile';
import type ISecretCrypto from '../security/ISecretCrypto';
import type { TorneClientOptions } from './ITorneClient';

/**
 * トル数連携の状態。
 * - ready: 有効で、認証情報が揃っている
 * - disabled: 利用者が無効にしている (EPGSTATION_TORU_ENABLED=false / torne.enabled=false)
 * - unconfigured: 有効だが認証情報が揃っていない・復号できない (未設定の状態)
 * 画面は disabled と unconfigured で文言と導線を変えるため、両者を区別して返す
 */
export type TorneSetupState = 'ready' | 'disabled' | 'unconfigured';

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
    if (resolveTorneEnabledFlag(env, config) !== 'true') return null;
    const credentials = resolveTorneCredentials(env, config, crypto);
    if (credentials === null) return null;
    return { credentials, timeoutMs: 10_000 };
}

/**
 * 連携の状態を判定する。利用者が無効にしたのか、有効だが未設定なのかを区別する。
 * @param env 環境変数
 * @param config トル数連携設定
 * @param crypto 保存済み資格情報の復号
 * @return TorneSetupState
 */
export function getTorneSetupState(
    env: NodeJS.ProcessEnv = process.env,
    config?: IConfigFile['torne'],
    crypto?: Pick<ISecretCrypto, 'isEncrypted' | 'decrypt'>,
): TorneSetupState {
    if (resolveTorneEnabledFlag(env, config) !== 'true') return 'disabled';
    return resolveTorneCredentials(env, config, crypto) === null ? 'unconfigured' : 'ready';
}

export function isTorneEnabled(
    env?: NodeJS.ProcessEnv,
    config?: IConfigFile['torne'],
    crypto?: Pick<ISecretCrypto, 'isEncrypted' | 'decrypt'>,
): boolean {
    return getTorneSetupState(env, config, crypto) === 'ready';
}

/** 有効フラグ。環境変数を優先し、無ければ設定 (既定は有効) */
function resolveTorneEnabledFlag(env: NodeJS.ProcessEnv, config?: IConfigFile['torne']): string {
    return env.EPGSTATION_TORU_ENABLED ?? String(config?.enabled ?? true);
}

/** 6 項目の認証情報を解決する。欠ける・復号できない場合は null */
function resolveTorneCredentials(
    env: NodeJS.ProcessEnv,
    config?: IConfigFile['torne'],
    crypto?: Pick<ISecretCrypto, 'isEncrypted' | 'decrypt'>,
): TorneClientOptions['credentials'] | null {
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
        return credentials;
    } catch {
        // 鍵の変更や破損で復号できなくてもサーバーの起動・録画を続ける。
        return null;
    }
}
