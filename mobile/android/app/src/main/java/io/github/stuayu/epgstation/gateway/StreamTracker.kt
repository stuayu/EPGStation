package io.github.stuayu.epgstation.gateway

import java.util.concurrent.atomic.AtomicLong
import okhttp3.Call

internal enum class StreamKind {
    VIDEO,
    AUDIO,
    OTHER,
}

internal fun classifyStream(target: String): StreamKind {
    val path = target.substringBefore('?')
    return when {
        path.startsWith("/api/streams/") && path.endsWith("/aac") -> StreamKind.AUDIO
        path.startsWith("/api/streams/") || path.startsWith("/streamfiles/") -> StreamKind.VIDEO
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
