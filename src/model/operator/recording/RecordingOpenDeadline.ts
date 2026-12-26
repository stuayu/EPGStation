/** 取得を期限・中止で打ち切る。中止を無視する上流の遅延応答も解放する。 */
export function waitForRecordingOpen<T>(
    request: Promise<T>,
    timeoutMs: number | null,
    signal: AbortSignal | undefined,
    disposeLate: (value: T) => void,
    timeoutMessage = `RecordingConnectTimeout:${timeoutMs}ms`,
): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        let settled = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const cleanup = (): void => {
            if (timer !== undefined) clearTimeout(timer);
            signal?.removeEventListener('abort', onAbort);
        };
        const fail = (error: unknown): void => {
            if (settled) return;
            settled = true;
            cleanup();
            reject(error);
        };
        const onAbort = (): void => fail(new Error('Recording stream open aborted'));
        void request.then(value => {
            if (settled) {
                try {
                    disposeLate(value);
                } catch {
                    /* 遅延応答の解放失敗で未処理拒否を発生させない */
                }
                return;
            }
            settled = true;
            cleanup();
            resolve(value);
        }, fail);
        if (signal?.aborted) onAbort();
        else signal?.addEventListener('abort', onAbort, { once: true });
        if (!settled && timeoutMs !== null) timer = setTimeout(() => fail(new Error(timeoutMessage)), timeoutMs);
    });
}
