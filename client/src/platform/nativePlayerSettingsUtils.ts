/** ネイティブプレイヤーの端末設定 (実験的) */
export interface NativePlayerSettings {
    enabled: boolean;
}

/** 既定値は無効。Web UI の挙動を変えないため、利用者が明示的に有効にするまで使わない */
export const DEFAULT_NATIVE_PLAYER_SETTINGS: NativePlayerSettings = { enabled: false };

/** 端末ごとの localStorage キー。サーバー同期の対象にはしない */
export const NATIVE_PLAYER_SETTINGS_KEY = 'epgstation.platform.nativePlayer';

/**
 * 保存値を設定として読める形へ補正する。不正な値は既定値 (無効) に戻す。
 * @param value: unknown 保存値 (JSON.parse 直後の値)
 * @return NativePlayerSettings 補正後の設定
 */
export function normalizeNativePlayerSettings(value: unknown): NativePlayerSettings {
    if (typeof value !== 'object' || value === null) return { ...DEFAULT_NATIVE_PLAYER_SETTINGS };

    const enabled = (value as Record<string, unknown>).enabled;

    return { enabled: typeof enabled === 'boolean' ? enabled : DEFAULT_NATIVE_PLAYER_SETTINGS.enabled };
}

/**
 * この端末の保存済み設定を読む。localStorage が使えない場合は既定値を返す。
 * @return NativePlayerSettings 設定
 */
export function readNativePlayerSettings(): NativePlayerSettings {
    try {
        return normalizeNativePlayerSettings(JSON.parse(localStorage.getItem(NATIVE_PLAYER_SETTINGS_KEY) ?? 'null'));
    } catch (_err) {
        return { ...DEFAULT_NATIVE_PLAYER_SETTINGS };
    }
}

/**
 * 設定をこの端末へ保存する。localStorage が使えない環境では保存しない。
 * @param settings: NativePlayerSettings 保存する設定
 */
export function saveNativePlayerSettings(settings: NativePlayerSettings): void {
    try {
        localStorage.setItem(NATIVE_PLAYER_SETTINGS_KEY, JSON.stringify(normalizeNativePlayerSettings(settings)));
    } catch (_err) {
        // localStorage が使えない環境では保存しない
    }
}

/**
 * ネイティブプレイヤーを使うかを決める。ネイティブアプリで、設定が有効で、ライブのときだけ true。
 * 録画・オフライン保存は対象外 (録画の再生は既存の経路を変えない)。
 * @param input.isNativeApp: boolean ネイティブアプリの中か
 * @param input.enabled: boolean 端末設定が有効か
 * @param input.isLive: boolean ライブ視聴か
 * @return boolean ネイティブプレイヤーを使うなら true
 */
export function shouldUseNativePlayer(input: { isNativeApp: boolean; enabled: boolean; isLive: boolean }): boolean {
    return input.isNativeApp === true && input.enabled === true && input.isLive === true;
}
