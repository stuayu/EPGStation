import type IStreamApiModel from '../model/api/streams/IStreamApiModel';

// サーバーの失効は15秒。10秒間隔で延長し、失敗中は1秒空けて再送する。
const KEEP_TIMEOUT_MS = 2000;
// 即時に失敗する通信断でも、失効前に復旧を拾えるよう間隔を空けて再送し続ける
const KEEP_RETRY_MS = 1000;
const KEEP_MAX_FAST_RETRIES = 20;

/**
 * 配信の割り当てごとに1本だけ延長要求を送り、停止後の応答を無視する。
 * id に関数を渡した場合は、呼ぶたびに現在の配信を読み、404 の後も次の配信を延長する。
 */
export function startHlsKeepAlive(api: Pick<IStreamApiModel, 'keep'>, id: number | (() => number | null), onLost: () => void, intervalMs = 10000): () => void {
    const lifetime = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = (): void => {
        clearTimeout(timer);
        lifetime.abort();
    };
    let failures = 0;
    const schedule = (delay: number): void => {
        if (!lifetime.signal.aborted) timer = setTimeout(() => void tick().catch(err => console.error(err)), delay);
    };
    const tick = async (): Promise<void> => {
        const target = typeof id === 'function' ? id() : id;
        if (target === null) return schedule(intervalMs);
        try {
            await api.keep(target, KEEP_TIMEOUT_MS, lifetime.signal);
            failures = 0;
            schedule(intervalMs);
        } catch (err) {
            if (lifetime.signal.aborted) return;
            const status = (err as { response?: { status?: number } } | null)?.response?.status;
            if (status === 404) {
                if (typeof id === 'function') schedule(intervalMs);
                else stop();
                onLost();
                return;
            }
            console.error(err);
            // 認可エラーなどは直ちに再送しない。通信途絶・過負荷のみ短い間隔で再送する。
            const retriable = status === undefined || status >= 500 || status === 408;
            // 長い通信断では失効後も毎秒送り続けないよう、通常の間隔へ戻す
            schedule(retriable && ++failures <= KEEP_MAX_FAST_RETRIES ? KEEP_RETRY_MS : intervalMs);
        }
    };
    schedule(intervalMs);
    return stop;
}
