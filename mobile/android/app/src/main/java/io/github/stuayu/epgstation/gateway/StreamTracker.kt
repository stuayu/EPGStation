package io.github.stuayu.epgstation.gateway

import java.util.concurrent.atomic.AtomicLong
import okhttp3.Call

internal enum class StreamKind {
    VIDEO,
    AUDIO,
    OTHER,
}

internal fun classifyStream(target: String): StreamKind {
    val segments = target.substringBefore('?').split('/').filter { it.isNotEmpty() }
    val apiIndex = segments.indexOf("api")
    val apiResource = segments.getOrNull(apiIndex + 1)
    return when {
        apiIndex >= 0 && apiResource == "streams" && segments.lastOrNull() == "aac" ->
            StreamKind.AUDIO
        apiIndex >= 0 && apiResource == "streams" && segments.size > apiIndex + 2 ->
            StreamKind.VIDEO
        apiIndex >= 0 && apiResource == "videos" && segments.size == apiIndex + 3 ->
            StreamKind.VIDEO
        apiIndex >= 0 &&
            apiResource == "videos" &&
            segments.size == apiIndex + 4 &&
            segments.last() in setOf("original", "offline") -> StreamKind.VIDEO
        "streamfiles" in segments -> StreamKind.VIDEO
        else -> StreamKind.OTHER
    }
}

internal class StreamTracker {
    private val active = mutableSetOf<Call>()
    private val video = AtomicLong()
    private val audio = AtomicLong()
    private val other = AtomicLong()

    @Synchronized
    fun register(kind: StreamKind, call: Call) {
        if (kind == StreamKind.VIDEO) active.add(call)
    }

    @Synchronized
    fun unregister(call: Call) {
        active.remove(call)
    }

    @Synchronized
    fun disconnectVideo() {
        active.forEach { it.cancel() }
        active.clear()
    }

    fun count(kind: StreamKind, bytes: Int) {
        when (kind) {
            StreamKind.VIDEO -> video
            StreamKind.AUDIO -> audio
            StreamKind.OTHER -> other
        }.addAndGet(bytes.toLong())
    }

    fun snapshot() = Triple(video.get(), audio.get(), other.get())
}
