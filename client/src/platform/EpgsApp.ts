import { Capacitor, registerPlugin } from '@capacitor/core';
import type { PluginListenerHandle } from '@capacitor/core';
import type { ConnectionProfileSummary } from '@/util/ConnectionSwitcherUtil';
import { normalizeConnectionProfiles } from '@/util/ConnectionSwitcherUtil';

/** ネイティブアプリ本体の機能 (ネイティブ側は別実装) */
export interface EpgsAppPlugin {
    /** 接続先 (サーバー URL) の設定画面を開く */
    openConnectionSettings(): Promise<void>;
    /** 登録済みの接続先の一覧 (タイトルバーの切り替えに使う) */
    getConnectionProfiles(): Promise<{ profiles: ConnectionProfileSummary[] }>;
    /** 接続先を切り替える。成功するとアプリ本体の画面が作り直される */
    selectConnectionProfile(options: { id: string }): Promise<void>;
    /** ピクチャーインピクチャーの出入り。値は `{ active: boolean }` */
    addListener(event: 'pip', listener: (data: unknown) => void): Promise<PluginListenerHandle>;
}

const noop: EpgsAppPlugin = {
    async openConnectionSettings() {},
    async getConnectionProfiles() {
        return { profiles: [] };
    },
    async selectConnectionProfile() {},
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
 * 登録済みの接続先を返す。Web では空。取得に失敗しても空にする (切り替えを出さないだけで、画面は使える)。
 * @return Promise<ConnectionProfileSummary[]>
 */
export async function getConnectionProfiles(): Promise<ConnectionProfileSummary[]> {
    try {
        const result = await EpgsApp.getConnectionProfiles();

        return normalizeConnectionProfiles(result?.profiles);
    } catch {
        return [];
    }
}

/**
 * 接続先を切り替える。Web では何もしない。
 * @param id 切り替える接続先の id
 */
export function selectConnectionProfile(id: string): Promise<void> {
    return EpgsApp.selectConnectionProfile({ id });
}

/**
 * Android の PiP の出入りを購読する。Web では何もしない。
 * @param listener: (data: unknown) => void 受け取り関数 (値は `{ active }`)
 * @return Promise<PluginListenerHandle> 購読解除用のハンドル
 */
export function onAppPictureInPicture(listener: (data: unknown) => void): Promise<PluginListenerHandle> {
    return EpgsApp.addListener('pip', listener);
}
