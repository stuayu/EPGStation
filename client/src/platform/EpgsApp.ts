import { Capacitor, registerPlugin } from '@capacitor/core';
import type { PluginListenerHandle } from '@capacitor/core';

/** ネイティブアプリ本体の機能 (ネイティブ側は別実装) */
export interface EpgsAppPlugin {
    /** 接続先 (サーバー URL) の設定画面を開く */
    openConnectionSettings(): Promise<void>;
    /** ピクチャーインピクチャーの出入り。値は `{ active: boolean }` */
    addListener(event: 'pip', listener: (data: unknown) => void): Promise<PluginListenerHandle>;
}

const noop: EpgsAppPlugin = {
    async openConnectionSettings() {},
    async addListener() {
        return {
            async remove() {},
        };
    },
};

export const EpgsApp: EpgsAppPlugin = Capacitor.isNativePlatform() ? registerPlugin<EpgsAppPlugin>('EpgsApp') : noop;

/**
 * 接続先の設定画面を開く。Web では何もしない。
 * @return Promise<void>
 */
export function openConnectionSettings(): Promise<void> {
    return EpgsApp.openConnectionSettings();
}

/**
 * Android の PiP の出入りを購読する。Web では何もしない。
 * @param listener: (data: unknown) => void 受け取り関数 (値は `{ active }`)
 * @return Promise<PluginListenerHandle> 購読解除用のハンドル
 */
export function onAppPictureInPicture(listener: (data: unknown) => void): Promise<PluginListenerHandle> {
    return EpgsApp.addListener('pip', listener);
}
