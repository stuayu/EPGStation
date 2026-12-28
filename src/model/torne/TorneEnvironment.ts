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

/** 認証情報 6 項目の名前 (順序は応答と検証の順) */
export const TORNE_CREDENTIAL_KEYS: readonly (keyof TorneClientOptions['credentials'])[] = [
    'username',
    'password',
    'mobileIdAuth',
    'userId',
    'deviceId',
    'version',
];

const TORNE_CREDENTIAL_ENV_NAMES: Record<keyof TorneClientOptions['credentials'], string> = {
    username: 'EPGSTATION_TORNE_USERNAME',
    password: 'EPGSTATION_TORNE_PASSWORD',
    mobileIdAuth: 'EPGSTATION_TORNE_MOBILE_ID_AUTH',
    userId: 'EPGSTATION_TORNE_USER_ID',
    deviceId: 'EPGSTATION_TORNE_DEVICE_ID',
    version: 'EPGSTATION_TORNE_VERSION',
};

/**
 * 認証情報 1 項目の実効値。環境変数を優先し、設定から読む値は暗号化されていれば復号する。
 * 無ければ空文字。復号に失敗したときは例外を投げる (呼び出し側で握る)
 * @param key 項目名
 * @param env 環境変数
 * @param config トル数連携設定
 * @param crypto 保存済み資格情報の復号
 * @return 実効値 (無ければ空文字)
 */
export function resolveTorneCredentialValue(
    key: keyof TorneClientOptions['credentials'],
    env: NodeJS.ProcessEnv = process.env,
    config?: IConfigFile['torne'],
    crypto?: Pick<ISecretCrypto, 'isEncrypted' | 'decrypt'>,
): string {
    const envName = TORNE_CREDENTIAL_ENV_NAMES[key];
    const value = env[envName] ?? config?.[key];
    if (typeof value !== 'string') return '';
    return env[envName] === undefined && crypto?.isEncrypted(value) ? crypto.decrypt(value) : value;
}

/** 6 項目の認証情報を解決する。欠ける・復号できない場合は null */
function resolveTorneCredentials(
    env: NodeJS.ProcessEnv,
    config?: IConfigFile['torne'],
    crypto?: Pick<ISecretCrypto, 'isEncrypted' | 'decrypt'>,
): TorneClientOptions['credentials'] | null {
    const credential = (key: keyof TorneClientOptions['credentials']): string =>
        resolveTorneCredentialValue(key, env, config, crypto);
    try {
        const credentials = {
            username: credential('username'),
            password: credential('password'),
            mobileIdAuth: credential('mobileIdAuth'),
            userId: credential('userId'),
            deviceId: credential('deviceId'),
            version: credential('version'),
        };
        if (Object.values(credentials).some(value => value.trim().length === 0)) return null;
        return credentials;
    } catch {
        // 鍵の変更や破損で復号できなくてもサーバーの起動・録画を続ける。
        return null;
    }
}
