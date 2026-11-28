package io.github.stuayu.epgstation.player

/**
 * ゲートウェイ相対パスを 127.0.0.1 上の再生 URL へ変換する。 絶対 URL や `//` 始まりのパスは外部への接続になるため受け付けず null を返す。
 *
 * @param port ゲートウェイの待ち受けポート
 * @param path `/api/...` 形式のパス
 * @return 再生 URL。不正なパスのとき null
 */
fun buildGatewayPlaybackUrl(port: Int, path: String): String? {
    if (!path.startsWith("/")) return null
    if (path.startsWith("//") || path.contains("://")) return null
    return "http://127.0.0.1:$port$path"
}
