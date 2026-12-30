/** 読み取り専用APIの待機を制限する。DB書込には使用しない。timeoutMs が 0 なら制限しない。 */
export async function withEpgReadDeadline<T>(read: () => Promise<T>, timeoutMs: number, label: string): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        return await Promise.race([
            Promise.resolve().then(read),
            new Promise<never>((_, reject) => {
                if (timeoutMs <= 0) return;
                timer = setTimeout(() => reject(new Error(`EPGReadTimeout: ${label} (${timeoutMs}ms)`)), timeoutMs);
            }),
        ]);
    } finally {
        if (timer !== undefined) clearTimeout(timer);
    }
}
