/**
 * 再生セッション ID (UUID v4) の生成と、配信 URL への付与。
 * クライアントの bundle から import されるため、Node API をモジュールの最上位で評価しない。
 */

const UUID_V4_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** 乱数源。テストや無い環境の差し替え用。既定は実行環境の crypto */
export interface PlaybackSessionIdSource {
    randomUUID?: () => string;
    getRandomValues?: (bytes: Uint8Array) => unknown;
}

/**
 * サーバが受け付ける形式 (UUID v4) か判定する。
 * @param value: unknown 判定対象
 * @return boolean
 */
export function isPlaybackSessionId(value: unknown): value is string {
    return typeof value === 'string' && UUID_V4_PATTERN.test(value);
}

/**
 * 既定の乱数源。`crypto.randomUUID` は安全なコンテキスト (https / localhost) でしか使えないため、
 * LAN の http アクセスでも動くよう呼び出し時に存在を確かめる。
 * @return PlaybackSessionIdSource
 */
function defaultSource(): PlaybackSessionIdSource {
    if (typeof crypto === 'undefined') return {};

    return {
        randomUUID: typeof crypto.randomUUID === 'function' ? () => crypto.randomUUID() : undefined,
        getRandomValues:
            typeof crypto.getRandomValues === 'function'
                ? (bytes: Uint8Array): unknown => {
                      crypto.getRandomValues(bytes as Uint8Array<ArrayBuffer>);
                      return bytes;
                  }
                : undefined,
    };
}

/**
 * 再生セッション ID を 1 つ生成する (UUID v4)。
 * randomUUID が無い環境では getRandomValues から組み、それも無ければ Math.random で組む。
 * @param source: PlaybackSessionIdSource 乱数源
 * @return string UUID v4 (小文字)
 */
export function createPlaybackSessionId(source: PlaybackSessionIdSource = defaultSource()): string {
    if (typeof source.randomUUID === 'function') {
        const id = source.randomUUID();
        if (isPlaybackSessionId(id)) return id.toLowerCase();
    }

    const bytes = new Uint8Array(16);
    if (typeof source.getRandomValues === 'function') {
        source.getRandomValues(bytes);
    } else {
        for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
    }
    // バージョン 4 と RFC 4122 のバリアントを立てる
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;

    const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');

    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * 配信 URL へ playbackSessionId を付ける。id が無い・不正なら URL をそのまま返す。
 * 既存のクエリ (`?mode=3`) を壊さないよう、`?` / `&` を使い分ける。
 * @param url: string 配信 URL (絶対 / 相対 / パスのいずれでも可)
 * @param playbackSessionId: string | null 付与する ID
 * @return string
 */
export function appendPlaybackSessionId(url: string, playbackSessionId: string | null): string {
    if (!isPlaybackSessionId(playbackSessionId)) return url;
    const separator = url.includes('?') ? '&' : '?';

    return `${url}${separator}playbackSessionId=${encodeURIComponent(playbackSessionId)}`;
}
