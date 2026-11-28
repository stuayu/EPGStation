import type { BackgroundAudioBitrate } from './backgroundAudioUtils';

/** バックグラウンド音声の端末設定 */
export interface BackgroundAudioSettings {
    enabled: boolean;
    bitrate: BackgroundAudioBitrate;
}

/** 選択できる音質。0 は原音 (再エンコードなし)。表示順もこの並び */
export const BACKGROUND_AUDIO_BITRATES: readonly BackgroundAudioBitrate[] = [0, 64, 96, 128, 192];

/** 既定値。音声のみ再生は既定で有効、音質は原音 (0、再エンコードなし) */
export const DEFAULT_BACKGROUND_AUDIO_SETTINGS: BackgroundAudioSettings = { enabled: true, bitrate: 0 };

/** 端末ごとの localStorage キー。サーバー同期の対象にはしない */
export const BACKGROUND_AUDIO_SETTINGS_KEY = 'epgstation.platform.backgroundAudio';

/**
 * 保存値を設定として読める形へ補正する。不正な値は既定値に置き換える。
 * @param value: unknown 保存値 (JSON.parse 直後の値)
 * @return BackgroundAudioSettings 補正後の設定
 */
export function normalizeBackgroundAudioSettings(value: unknown): BackgroundAudioSettings {
    if (typeof value !== 'object' || value === null) return { ...DEFAULT_BACKGROUND_AUDIO_SETTINGS };

    const record = value as Record<string, unknown>;
    const enabled = typeof record.enabled === 'boolean' ? record.enabled : DEFAULT_BACKGROUND_AUDIO_SETTINGS.enabled;
    const bitrate = toBackgroundAudioBitrate(record.bitrate);

    return { enabled, bitrate };
}

/**
 * 音質の値を選択肢のいずれかへ変換する。数値の文字列は許容し、選択肢に無い値は既定値 (原音) にする。
 * @param value: unknown 音質の候補
 * @return BackgroundAudioBitrate 選択肢のいずれか
 */
function toBackgroundAudioBitrate(value: unknown): BackgroundAudioBitrate {
    const candidate = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
    const found = BACKGROUND_AUDIO_BITRATES.find(bitrate => bitrate === candidate);

    return found ?? DEFAULT_BACKGROUND_AUDIO_SETTINGS.bitrate;
}

/**
 * この端末の保存済み設定を読む。localStorage が使えない場合は既定値を返す。
 * @return BackgroundAudioSettings 設定
 */
export function readBackgroundAudioSettings(): BackgroundAudioSettings {
    try {
        return normalizeBackgroundAudioSettings(JSON.parse(localStorage.getItem(BACKGROUND_AUDIO_SETTINGS_KEY) ?? 'null'));
    } catch (_err) {
        return { ...DEFAULT_BACKGROUND_AUDIO_SETTINGS };
    }
}

/**
 * 設定をこの端末へ保存する。localStorage が使えない環境では保存しない。
 * @param settings: BackgroundAudioSettings 保存する設定
 */
export function saveBackgroundAudioSettings(settings: BackgroundAudioSettings): void {
    try {
        localStorage.setItem(BACKGROUND_AUDIO_SETTINGS_KEY, JSON.stringify(settings));
    } catch (_err) {
        // localStorage が使えない環境では保存しない
    }
}
