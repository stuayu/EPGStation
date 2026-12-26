<template>
    <section class="mt-3" aria-label="分割録画の連続プレビュー">
        <p class="text-caption">映像・主音声の連続プレビュー。字幕・放送時刻・再生位置の指定には対応していません。</p>
        <p v-if="active && firstSegment === 2" class="text-caption">主TSの同一性を確認する記録がないため、第2断片から再生します。</p>
        <v-btn v-if="!active" size="small" variant="outlined" @click="start">連続プレビューを開始</v-btn>
        <template v-else>
            <video ref="video" muted playsinline style="width: 100%; max-height: 45vh" @ended="finish" @error="mediaError" />
            <v-btn v-if="playing" size="small" @click="pause">一時停止</v-btn>
            <v-btn v-else-if="prepared" size="small" @click="play">再生</v-btn>
            <v-btn v-if="prepared" size="small" @click="toggleMute">{{ muted ? '音を出す' : '消音' }}</v-btn>
            <v-btn size="small" @click="stop">プレビューを停止</v-btn>
        </template>
        <div role="status" class="text-caption">{{ notice }}</div>
    </section>
</template>
<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, watch } from 'vue';
import type Hls from 'hls.js';
const props = defineProps<{ sessionId: number }>();
const firstSegment = ref<number | null>(null);
const video = ref<HTMLVideoElement | null>(null),
    active = ref(false),
    prepared = ref(false),
    playing = ref(false),
    muted = ref(true),
    notice = ref('');
let generation = 0,
    owner = '',
    hls: Hls | null = null,
    timer: ReturnType<typeof setTimeout> | undefined,
    request: AbortController | null = null;
const root = (): string => new URL('./api/recording-preview/', document.baseURI).href;
const header = { 'X-EPG-Preview': '1' };
const validId = (id: unknown): id is string => typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id);
async function remove(id: string): Promise<boolean> {
    const ctrl = new AbortController(),
        deadline = setTimeout(() => ctrl.abort(), 5000);
    try {
        const r = await fetch(root() + id, { method: 'DELETE', headers: header, credentials: 'same-origin', signal: ctrl.signal });
        return r.ok || r.status === 404;
    } catch {
        return false;
    } finally {
        clearTimeout(deadline);
    }
}
async function close(text: string): Promise<void> {
    const g = ++generation,
        id = owner;
    owner = '';
    active.value = false;
    prepared.value = false;
    playing.value = false;
    muted.value = true;
    firstSegment.value = null;
    clearTimeout(timer);
    request?.abort();
    request = null;
    hls?.destroy();
    hls = null;
    if (video.value) {
        video.value.pause();
        video.value.removeAttribute('src');
        video.value.load();
    }
    notice.value = text;
    if (id && !(await remove(id)) && g === generation) notice.value = '停止を確認できませんでした。サーバー側のセッション期限を待ちます。';
}
function stop(): void {
    void close('停止しました。');
}
function finish(): void {
    if (active.value) void close('プレビューが終了しました。');
}
function mediaError(): void {
    if (active.value && prepared.value) void close('再生できないため停止しました。');
}
function pause(): void {
    video.value?.pause();
    playing.value = false;
    notice.value = '一時停止中';
}
async function play(): Promise<void> {
    const g = generation,
        v = video.value;
    if (!v) return;
    try {
        await v.play();
        if (g === generation) {
            playing.value = true;
            notice.value = '再生中';
        }
    } catch {
        if (g === generation) notice.value = '「再生」を押してください。';
    }
}
function toggleMute(): void {
    if (video.value) {
        muted.value = !muted.value;
        video.value.muted = muted.value;
    }
}
function schedule(g: number, id: string): void {
    timer = setTimeout(async () => {
        if (g !== generation || owner !== id) return;
        const c = new AbortController(),
            deadline = setTimeout(() => c.abort(), 8000);
        request = c;
        try {
            const r = await fetch(root() + id + '/keep', { method: 'PUT', headers: header, credentials: 'same-origin', signal: c.signal });
            if (!r.ok) throw Error();
            if (g === generation) schedule(g, id);
        } catch {
            if (g === generation) void close('視聴セッションを維持できないため停止しました。');
        } finally {
            clearTimeout(deadline);
            if (request === c) request = null;
        }
    }, 10000);
}
async function start(): Promise<void> {
    if (active.value) return;
    const g = ++generation;
    active.value = true;
    notice.value = '録画断片を確認中…';
    await nextTick();
    if (g !== generation) return;
    const c = new AbortController(),
        deadline = setTimeout(() => c.abort(), 20000);
    request = c;
    try {
        const r = await fetch(root() + 'start/' + props.sessionId, { method: 'POST', headers: header, credentials: 'same-origin', signal: c.signal });
        if (!r.ok) throw Error(String(r.status));
        const value = await r.json();
        if (!validId(value.id)) throw Error();
        if (g !== generation) {
            await remove(value.id);
            return;
        }
        owner = value.id;
        firstSegment.value = value.firstSegment;
        schedule(g, owner);
        const v = video.value;
        if (!v) throw Error();
        const url = root() + owner + '/media/stream0.m3u8';
        if (v.canPlayType('application/vnd.apple.mpegurl')) v.src = url;
        else {
            const Engine = (await import('hls.js')).default;
            if (g !== generation) return;
            if (!Engine.isSupported()) throw Error();
            hls = new Engine({ lowLatencyMode: false, startPosition: 0 });
            hls.on(Engine.Events.ERROR, (_e, data) => {
                if (g === generation && data.fatal) void close('再生できないため停止しました。');
            });
            hls.attachMedia(v);
            hls.loadSource(url);
        }
        prepared.value = true;
        notice.value = value.firstSegment === 2 ? '主TSが確認できないため第2断片から開始します。' : '先頭から開始します。';
        await play();
    } catch (err) {
        if (g === generation) void close(err instanceof Error && err.message === '429' ? '別のプレビューが使用中です。' : 'プレビューを開始できませんでした。');
    } finally {
        clearTimeout(deadline);
        if (request === c) request = null;
    }
}
watch(
    () => props.sessionId,
    () => {
        void close('');
    },
);
onBeforeUnmount(() => {
    void close('');
});
</script>
