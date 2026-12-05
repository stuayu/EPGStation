import { Capacitor, registerPlugin } from '@capacitor/core';
import { installEnvironmentCollectors } from './AppLogCollectors';
import { AppLogBuffer, normalizeLogEntry, stringifyConsoleArgs } from './appLogUtils';
import type { AppLogEntry } from './appLogUtils';

/** ネイティブ側のログ (ネイティブ側は別実装: EpgsApp プラグインの getLogs / clearLogs) */
interface NativeLogPlugin {
    getLogs(): Promise<{ entries: unknown[]; appVersion?: string; os?: string; device?: string }>;
    clearLogs(): Promise<void>;
}

const nativeLog: NativeLogPlugin | null = Capacitor.isNativePlatform() ? registerPlugin<NativeLogPlugin>('EpgsApp') : null;

/** JS 側のログ。console の warn / error / info と、未捕捉のエラーを集める */
const jsLog = new AppLogBuffer();
let installed = false;

/**
 * JS 側のログへ 1 行足す。アプリ内ログ画面に出る (秘密は自動で伏せる)。
 * 記録で本来の処理を止めないよう、失敗しても例外を投げない。
 * @param level: 'debug' | 'info' | 'warn' | 'error'
 * @param category: string 分類 (page / net / native / dplayer / api など)
 * @param message: string 本文
 */
export function logApp(level: 'debug' | 'info' | 'warn' | 'error', category: string, message: string): void {
    try {
        jsLog.add(level, category, message);
    } catch {
        // ログで本来の処理を止めない
    }
}

// 単体テストで読み込む純粋なモジュールは、この名前の関数経由でログへ残す (import すると循環・解決の問題が出るため)
(globalThis as { __epgsAppLog?: typeof logApp }).__epgsAppLog = logApp;

/**
 * console と未捕捉エラーの収集を始める。何度呼んでも 1 回だけ。元の console の動作は変えない。
 */
export function installAppLogCapture(): void {
    if (installed) return;
    installed = true;
    for (const [method, level] of [
        ['info', 'info'],
        ['warn', 'warn'],
        ['error', 'error'],
    ] as const) {
        const original = console[method].bind(console);
        console[method] = (...args: unknown[]): void => {
            try {
                jsLog.add(level, 'console', stringifyConsoleArgs(args));
            } catch {
                // ログの収集で本来の処理を止めない
            }
            original(...args);
        };
    }
    window.addEventListener('error', event => jsLog.add('error', 'window', `${event.message} (${event.filename ?? ''}:${event.lineno ?? 0})`));
    window.addEventListener('unhandledrejection', event => jsLog.add('error', 'promise', stringifyConsoleArgs([event.reason])));
    try {
        installEnvironmentCollectors(logApp);
    } catch (err) {
        jsLog.add('warn', 'app', `環境ログの収集を始められません: ${stringifyConsoleArgs([err])}`);
    }
}

/** 取得したログ一式 */
export interface AppLogSnapshot {
    entries: AppLogEntry[];
    /** コピーの先頭に付ける情報 (バージョン・OS・端末) */
    header: string[];
}

/**
 * ネイティブと JS のログを集める。ネイティブ側が取れなければ JS のログだけを返し、header に理由を入れる。
 * @return Promise<{ native: AppLogEntry[]; js: AppLogEntry[]; header: string[] }>
 */
export async function fetchAppLogs(): Promise<{ native: AppLogEntry[]; js: AppLogEntry[]; header: string[] }> {
    const header: string[] = [`UA: ${navigator.userAgent}`, `platform: ${Capacitor.getPlatform()}`];
    let native: AppLogEntry[] = [];
    if (nativeLog !== null) {
        try {
            const result = await nativeLog.getLogs();
            native = (result.entries ?? []).map(entry => normalizeLogEntry(entry, 'native')).filter((entry): entry is AppLogEntry => entry !== null);
            if (typeof result.appVersion === 'string') header.push(`app: ${result.appVersion}`);
            if (typeof result.os === 'string') header.push(`os: ${result.os}`);
            if (typeof result.device === 'string') header.push(`device: ${result.device}`);
        } catch (err) {
            header.push(`ネイティブのログを取得できません: ${err instanceof Error ? err.message : String(err)}`);
        }
    } else {
        header.push('ネイティブのログはありません (Web)');
    }

    return { native, js: jsLog.snapshot(), header };
}

/** ネイティブと JS のログを消す */
export async function clearAppLogs(): Promise<void> {
    jsLog.clear();
    if (nativeLog !== null) await nativeLog.clearLogs();
}

/** ネイティブのログ機能があるか (アプリのときだけ true) */
export function hasNativeAppLog(): boolean {
    return nativeLog !== null;
}
