package io.github.stuayu.epgstation

import java.net.URI

/**
 * 保存する接続先 1 件。秘密値 (CF Access の Secret、Basic 認証のパスワード、CF Access の Cookie) を含むため、 端末では Keystore
 * で暗号化した JSON としてのみ保存する。
 *
 * @property id 接続先の識別子 (UUID)
 * @property port この接続先専用のループバックポート。0 は未確定 (起動時に割り当てて保存する)。オリジンを分けるため接続先ごとに固定する
 * @property fingerprint 初回接続で得たサーバ指紋。空なら未保存
 * @property cfAccessCookies ブラウザログインで得た Cookie (名前から値への対応)
 */
data class ServerProfileRecord(
    val id: String,
    val name: String,
    val externalUrl: String,
    val subDirectory: String = "",
    val lanUrl: String = "",
    val cfId: String = "",
    val cfSecret: String = "",
    val username: String = "",
    val password: String = "",
    val port: Int = 0,
    val fingerprint: String = "",
    val cfAccessCookies: Map<String, String> = emptyMap(),
)

/**
 * 接続先の一覧と選択中の接続先 id。ネイティブの状態を表す純粋なデータで、Android に依存しない。
 *
 * @property selectedId 選択中の接続先 id。接続先が無いときは null
 * @property profiles 保存順の接続先一覧
 */
data class ServerProfileList(
    val selectedId: String?,
    val profiles: List<ServerProfileRecord> = emptyList(),
) {
    /** id の接続先を返す。無ければ null。 */
    fun find(id: String?): ServerProfileRecord? = profiles.firstOrNull { it.id == id }

    /** 選択中の接続先を返す。無ければ null。 */
    fun selected(): ServerProfileRecord? = find(selectedId)

    /**
     * 接続先を選択する。
     *
     * @param id 選択する接続先の id
     * @return 選択を変えた一覧
     * @throws IllegalArgumentException 未登録の id のとき
     */
    fun select(id: String): ServerProfileList {
        require(find(id) != null) { "Unknown profile id" }
        return copy(selectedId = id)
    }

    /**
     * 同じ id の接続先があれば置き換え、無ければ末尾へ追加する。選択は変えない。
     *
     * @param record 保存する接続先
     * @return 更新後の一覧
     */
    fun upsert(record: ServerProfileRecord): ServerProfileList {
        val index = profiles.indexOfFirst { it.id == record.id }
        val next =
            if (index < 0) profiles + record
            else profiles.toMutableList().also { it[index] = record }
        return copy(profiles = next)
    }

    /**
     * id の接続先だけを変換する。該当が無ければそのままの一覧を返す。
     *
     * @param id 変換する接続先の id
     * @param transform 変換関数
     * @return 更新後の一覧
     */
    fun updateProfile(
        id: String,
        transform: (ServerProfileRecord) -> ServerProfileRecord,
    ): ServerProfileList {
        val current = find(id) ?: return this
        return upsert(transform(current))
    }

    /**
     * 接続先を削除する。削除したものが選択中なら、同じ位置の接続先 (無ければ直前) へ付け替える。
     *
     * @param id 削除する接続先の id
     * @return 削除後の一覧
     */
    fun remove(id: String): ServerProfileList {
        val index = profiles.indexOfFirst { it.id == id }
        if (index < 0) return this
        val next = profiles.filterIndexed { i, _ -> i != index }
        val nextSelected =
            if (selectedId != id) selectedId else next.getOrNull(minOf(index, next.size - 1))?.id
        return ServerProfileList(nextSelected, next)
    }
}

/**
 * URL のホスト名 (小文字、IPv6 は角括弧なし) を返す。解析できなければ null。
 *
 * @param url 対象の URL
 * @return ホスト名
 */
fun hostOfUrl(url: String): String? =
    try {
        URI(url).host?.lowercase()?.removePrefix("[")?.removeSuffix("]")?.takeIf { it.isNotEmpty() }
    } catch (_: Exception) {
        null
    }

/**
 * 表示名が未入力のときの既定値。外部 URL のホスト名を使い、取れなければ固定文字列にする。
 *
 * @param externalUrl 外部 URL
 * @return 表示名
 */
fun defaultProfileName(externalUrl: String): String = hostOfUrl(externalUrl) ?: "EPGStation"

/**
 * 編集で外部 URL が変わったとき、既存の Cloudflare Access Cookie を引き継ぐかを決める。 Cookie はホストに紐づくため、ホストが同じときだけ残す。
 *
 * @param existing 編集前の接続先 (新規なら null)
 * @param externalUrl 編集後の外部 URL
 * @return 引き継ぐ Cookie
 */
fun cookiesForExternalUrl(
    existing: ServerProfileRecord?,
    externalUrl: String,
): Map<String, String> {
    if (existing == null) return emptyMap()
    val before = hostOfUrl(existing.externalUrl) ?: return emptyMap()
    return if (before == hostOfUrl(externalUrl)) existing.cfAccessCookies else emptyMap()
}
