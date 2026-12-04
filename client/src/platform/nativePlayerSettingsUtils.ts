/** 録画をネイティブアプリから開くときの再生先。internal はアプリ内、external は外部アプリへ渡す */
export type DirectPlaybackTarget = 'internal' | 'external';

/** ネイティブプレイヤーの端末設定 (実験的) */
export interface NativePlayerSettings {
    enabled: boolean;
    directPlaybackTarget: DirectPlaybackTarget;
}

/**
 * 既定値は無効。Web UI の挙動を変えないため、利用者が明示的に有効にするまで使わない。
 * 録画の再生先は既定でアプリ内 (外部アプリへの自動起動はしない)。
 */
export const DEFAULT_NATIVE_PLAYER_SETTINGS: NativePlayerSettings = { enabled: false, directPlaybackTarget: 'internal' };

/** 端末ごとの localStorage キー。サーバー同期の対象にはしない */
export const NATIVE_PLAYER_SETTINGS_KEY = 'epgstation.platform.nativePlayer';

/**
 * 保存値を設定として読める形へ補正する。
 * enabled は boolean のときだけ採用する (保存済みの true / false は変えない)。
 * directPlaybackTarget はキー無し・不正値を internal に補正する (旧設定の互換)。
 * @param value: unknown 保存値 (JSON.parse 直後の値)
 * @return NativePlayerSettings 補正後の設定
 */
export function normalizeNativePlayerSettings(value: unknown): NativePlayerSettings {
    if (typeof value !== 'object' || value === null) return { ...DEFAULT_NATIVE_PLAYER_SETTINGS };

    const record = value as Record<string, unknown>;
    const enabled = typeof record.enabled === 'boolean' ? record.enabled : DEFAULT_NATIVE_PLAYER_SETTINGS.enabled;
    const directPlaybackTarget: DirectPlaybackTarget = record.directPlaybackTarget === 'external' ? 'external' : 'internal';

    return { enabled, directPlaybackTarget };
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
 * ネイティブアプリで設定が有効ならライブ・録画のネイティブ再生を試みる。
 * @param input.isNativeApp: boolean ネイティブアプリの中か
 * @param input.enabled: boolean 端末設定が有効か
 * @param input.isLive: boolean ライブ視聴か
 * @return boolean ネイティブプレイヤーを使うなら true
 */
export function shouldUseNativePlayer(input: { isNativeApp: boolean; enabled: boolean; isLive: boolean }): boolean {
    return input.isNativeApp === true && input.enabled === true;
}

/**
 * 録画を開いたときの行き先。
 * - 'native': ネイティブアプリで、ネイティブプレイヤーを使う設定 (視聴画面でネイティブ再生を試みる)
 * - 'dplayer-internal': ネイティブアプリで、ネイティブプレイヤーは使わない (視聴画面で DPlayer)
 * - 'external': ネイティブアプリで再生先を外部にする設定かつ外部 URL がある (外部アプリへ渡す)
 * - 'web-legacy': 通常の Web ブラウザ。従来どおり呼び出し側の既存経路を使う
 * 外部 URL が空・未定義なら外部へ渡さず内部へ戻す (未定義の URL を開かない)。
 * @param input.isNativeApp: boolean ネイティブアプリの中か
 * @param input.settings: NativePlayerSettings 端末設定
 * @param input.externalUrl: string | null | undefined 外部アプリへ渡す URL
 * @return DirectPlaybackRoute 行き先
 */
export function resolveDirectPlaybackRoute(input: {
    isNativeApp: boolean;
    settings: NativePlayerSettings;
    externalUrl: string | null | undefined;
}): DirectPlaybackRoute {
    if (input.isNativeApp !== true) return 'web-legacy';
    const hasExternalUrl = typeof input.externalUrl === 'string' && input.externalUrl.length > 0;
    if (input.settings.directPlaybackTarget === 'external' && hasExternalUrl) return 'external';

    return input.settings.enabled === true ? 'native' : 'dplayer-internal';
}

/** 録画を開く行き先 (resolveDirectPlaybackRoute の結果) */
export type DirectPlaybackRoute = 'native' | 'dplayer-internal' | 'external' | 'web-legacy';

/** 録画詳細の再生ボタンの並べ方。single は「再生」1 つ、multiple は「再生」と「配信設定を選んで再生」 */
export type RecordedPlayButtonLayout = 'single' | 'multiple';

/**
 * 録画詳細の再生ボタンを 1 つにまとめるかを決める。
 * iOS のネイティブプレイヤーは、元ファイルを直接読めず (IOS_RECORDED_FILE_PLUGIN_SUPPORTED)、
 * 配信の種類も変換 HLS の 1 種類だけなので、ファイルや配信方式を選ぶボタンは意味を持たない (画質は視聴画面で切り替える)。
 * DPlayer (ネイティブ無効・Web・Android) は、元ファイル・エンコード済み・各配信方式を選べるため従来どおり複数のボタンを出す。
 * @param input.isNativeApp: boolean ネイティブアプリの中か
 * @param input.settings: NativePlayerSettings 端末設定
 * @param input.os: string ネイティブ OS ('ios' / 'android' / それ以外は Web)
 * @return RecordedPlayButtonLayout
 */
export function resolveRecordedPlayButtonLayout(input: { isNativeApp: boolean; settings: NativePlayerSettings; os: string }): RecordedPlayButtonLayout {
    return input.isNativeApp === true && input.settings.enabled === true && input.os === 'ios' ? 'single' : 'multiple';
}

/**
 * 「再生」1 つのときに再生する録画ファイルを選ぶ。エンコード済みがあればそれ (変換の負荷が小さい)、無ければ先頭。
 * @param files: 録画ファイル。無い・空なら null
 * @return 選んだファイル。無ければ null
 */
export function pickPrimaryVideoFile<T extends { type: string }>(files: readonly T[] | undefined | null): T | null {
    if (files === undefined || files === null || files.length === 0) return null;

    return files.find(file => file.type === 'encoded') ?? files[0];
}
