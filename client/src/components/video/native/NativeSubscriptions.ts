import type { PluginListenerHandle } from '@capacitor/core';

type Subscribe = () => Promise<PluginListenerHandle>;

/** 1 回の初期化に紐づく購読。解除と競合して成功した購読も回収する。 */
export default class NativeSubscriptions {
    private handles: PluginListenerHandle[] = [];
    private closed = false;
    private cancel?: () => void;
    public ready = false;

    public async open(required: Subscribe[], optional: [string, Subscribe][], warn: (feature: string) => void): Promise<boolean> {
        if (this.closed) return false;
        const register = async (subscribe: Subscribe): Promise<void> => {
            const handle = await subscribe();
            if (this.closed) this.remove(handle);
            else this.handles.push(handle);
        };
        // 任意機能の応答待ちで映像の開始を遅らせない。
        for (const [feature, subscribe] of optional) {
            void register(subscribe).catch(err => {
                if (this.closed) return;
                console.warn(err);
                warn(feature);
            });
        }
        let timer: ReturnType<typeof setTimeout> | undefined;
        const cancelled = new Promise<false>((resolve, reject) => {
            this.cancel = () => resolve(false);
            // ブリッジが応答しない場合も再読み込みを可能にする。
            timer = setTimeout(() => reject(new Error('Native listener timeout')), 10000);
        });
        try {
            const registered = await Promise.race([Promise.all(required.map(register)), cancelled]);
            this.ready = registered !== false && !this.closed;
            return this.ready;
        } catch (err) {
            this.dispose();
            throw err;
        } finally {
            clearTimeout(timer);
            this.cancel = undefined;
        }
    }

    public dispose(): void {
        this.closed = true;
        this.ready = false;
        this.cancel?.();
        for (const handle of this.handles.splice(0)) this.remove(handle);
    }

    private remove(handle: PluginListenerHandle): void {
        void Promise.resolve()
            .then(() => handle.remove())
            .catch(err => console.error(err));
    }
}
