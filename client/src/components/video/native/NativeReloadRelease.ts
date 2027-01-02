import { Capacitor } from '@capacitor/core';
import { releaseNativePlayer } from '@/platform/NativePlayer';

type ReleasablePlugin = { release?: (options: { keepPresentation: boolean }) => Promise<void> };

/**
 * 読み直しのためにプレイヤーを解放する。全画面と PiP は保つ (画面を離れるときは releaseNativePlayer を使う)。
 * 古いアプリは指定を無視して従来どおり全て解除する。
 */
export default function releaseNativePlayerForReload(): Promise<void> {
    const plugin = (Capacitor as unknown as { Plugins?: Record<string, ReleasablePlugin | undefined> }).Plugins?.EpgsNativePlayer;

    return plugin?.release ? plugin.release({ keepPresentation: true }) : releaseNativePlayer();
}
