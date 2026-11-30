/**
 * サーバー設定 (システム設定) 画面を開けるかの判定。
 * Settings.vue の isShowSystemSettings と同じ基準 (featureFlags.systemSettings と管理者判定)。
 * 認証が無効なら全員が管理者相当。
 * @param {object | null} config サーバー設定 (未取得は null)
 * @param {{ enabled: boolean, user?: { role?: string } | null } | null} auth 認証状態 (取得失敗は null)
 * @return {boolean}
 */
export function isServerSettingsOpenable(config, auth) {
    if (!config || typeof config !== 'object') return false;
    if (config.featureFlags?.systemSettings === false) return false;
    if (!auth || typeof auth !== 'object') return false;
    return auth.enabled === false || auth.user?.role === 'admin';
}
