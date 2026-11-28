import { Capacitor } from '@capacitor/core';

/**
 * ネイティブアプリ (Capacitor) の中で動いているかを返す。
 * 画面側は Capacitor を直接参照せず、この関数で出し分ける。
 * @return boolean ネイティブアプリなら true
 */
export function isNativeApp(): boolean {
    return Capacitor.isNativePlatform();
}
