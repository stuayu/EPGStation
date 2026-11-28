package io.github.stuayu.epgstation.share

import android.content.Context
import java.io.File
import java.util.UUID

/** 共有用の一時画像ファイル (`cacheDir/share/`) の作成と掃除。バックグラウンドスレッドで呼ぶ。 */
internal object ShareImageFiles {
    /** 一時ファイルを置くディレクトリ名 (`cacheDir` 直下)。FileProvider の cache-path と一致させる。 */
    const val DIR_NAME = "share"

    /**
     * 共有用ディレクトリを返す (無ければ作る)。
     *
     * @param context コンテキスト
     * @return `cacheDir/share`
     */
    fun shareDir(context: Context): File {
        return File(context.cacheDir, DIR_NAME).also { it.mkdirs() }
    }

    /**
     * 24 時間より古い一時ファイル・ディレクトリを削除する。
     *
     * @param dir 共有用ディレクトリ
     * @param nowMs 現在時刻 (エポックミリ秒)
     */
    fun cleanExpired(dir: File, nowMs: Long) {
        val children = dir.listFiles() ?: return
        for (child in children) {
            if (ShareCacheCleanup.isExpired(child.lastModified(), nowMs)) {
                child.deleteRecursively()
            }
        }
    }

    /**
     * 共有用に画像を書き出す。呼び出しごとに専用の子ディレクトリを作り、同名衝突を避ける。
     *
     * @param dir 共有用ディレクトリ
     * @param fileName 書き出すファイル名 (`ShareFileName.sanitize` 済み)
     * @param bytes 画像のバイト列
     * @return 書き出したファイル
     */
    fun write(dir: File, fileName: String, bytes: ByteArray): File {
        val sub = File(dir, UUID.randomUUID().toString())
        if (!sub.mkdirs()) throw java.io.IOException("share directory unavailable")
        val file = File(sub, fileName)
        file.writeBytes(bytes)
        return file
    }
}
