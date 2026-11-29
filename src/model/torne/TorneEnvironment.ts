import { TorneClientOptions } from './ITorneClient';

/** 管理者環境変数が揃った場合だけ Torne クライアント設定を作る。
 * @param env 環境変数
 * @return TorneClientOptions。無効または不完全なら null
 */
export function resolveTorneClientOptions(env: NodeJS.ProcessEnv = process.env): TorneClientOptions | null {
    if (env.EPGSTATION_TORU_ENABLED !== 'true') return null;
    const credentials = {
        username: env.EPGSTATION_TORNE_USERNAME ?? '',
        password: env.EPGSTATION_TORNE_PASSWORD ?? '',
        mobileIdAuth: env.EPGSTATION_TORNE_MOBILE_ID_AUTH ?? '',
        userId: env.EPGSTATION_TORNE_USER_ID ?? '',
        deviceId: env.EPGSTATION_TORNE_DEVICE_ID ?? '',
        version: env.EPGSTATION_TORNE_VERSION ?? '',
    };
    if (Object.values(credentials).some(value => value.trim().length === 0)) return null;
    return { credentials, timeoutMs: 10_000 };
}

export function isTorneEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
    return resolveTorneClientOptions(env) !== null;
}
