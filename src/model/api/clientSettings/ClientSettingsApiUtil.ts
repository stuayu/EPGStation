export type ClientSettingsValidationError = 'InvalidClientSettings' | 'ClientSettingsTooLarge';

/** 設定オブジェクトと UTF-8 JSON サイズを検証する */
export const validateClientSettings = (settings: unknown): ClientSettingsValidationError | null => {
    if (typeof settings !== 'object' || settings === null || Array.isArray(settings)) {
        return 'InvalidClientSettings';
    }
    // レイアウトは per-device CAS API 以外から更新できないようにし、
    // /client-settings の全体 PUT が revision 検証を迂回する経路を閉じる。
    if (Object.hasOwn(settings, 'dashboardLayouts')) return 'InvalidClientSettings';
    return Buffer.byteLength(JSON.stringify(settings) ?? '', 'utf8') > 256 * 1024 ? 'ClientSettingsTooLarge' : null;
};
