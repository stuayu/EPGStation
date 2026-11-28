import { BackgroundAudio } from './BackgroundAudio';
import { normalizeBackgroundAudioSettings, readBackgroundAudioSettings, saveBackgroundAudioSettings } from './backgroundAudioSettingsUtils';
import type { BackgroundAudioSettings } from './backgroundAudioSettingsUtils';

/**
 * 保存済みの設定をネイティブ側へ渡す。アプリ起動時に一度呼ぶ。Web では no-op。
 */
export function applyBackgroundAudioSettings(): void {
    applySettings(readBackgroundAudioSettings());
}

/**
 * 設定の一部を変更して保存し、ネイティブ側へも反映する。
 * @param partial: Partial<Record<keyof BackgroundAudioSettings, unknown>> 変更する項目
 * @return BackgroundAudioSettings 反映後の設定
 */
export function updateBackgroundAudioSettings(partial: Partial<Record<keyof BackgroundAudioSettings, unknown>>): BackgroundAudioSettings {
    const next = normalizeBackgroundAudioSettings({ ...readBackgroundAudioSettings(), ...partial });
    saveBackgroundAudioSettings(next);
    applySettings(next);

    return next;
}

/**
 * ネイティブ側の音声専用再生へ設定を渡す。失敗しても画面操作は止めない。
 * @param settings: BackgroundAudioSettings 反映する設定
 */
function applySettings(settings: BackgroundAudioSettings): void {
    BackgroundAudio.setOptions({ enabled: settings.enabled, bitrate: settings.bitrate }).catch(err => console.error(err));
}
