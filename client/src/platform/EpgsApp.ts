import { Capacitor, registerPlugin } from '@capacitor/core';

/** ネイティブアプリ本体の機能 (ネイティブ側は別実装) */
export interface EpgsAppPlugin {
    /** 接続先 (サーバー URL) の設定画面を開く */
    openConnectionSettings(): Promise<void>;
}

const noop: EpgsAppPlugin = {
    async openConnectionSettings() {},
};

export const EpgsApp: EpgsAppPlugin = Capacitor.isNativePlatform() ? registerPlugin<EpgsAppPlugin>('EpgsApp') : noop;

/**
 * 接続先の設定画面を開く。Web では何もしない。
 * @return Promise<void>
 */
export function openConnectionSettings(): Promise<void> {
    return EpgsApp.openConnectionSettings();
}
