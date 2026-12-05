import { redactLogText } from './appLogUtils';

/** 収集した 1 行を渡す先 (AppLog.ts の JS ログへ入る) */
export type LogSink = (level: 'debug' | 'info' | 'warn' | 'error', category: string, message: string) => void;

/** 長い処理 (long task) を記録する下限 (ミリ秒) */
const LONG_TASK_MIN_MS = 200;
/** 同じ種類の記録を間引く間隔 (ミリ秒) */
const THROTTLE_MS = 5000;
/** メモリ・描画の見張りの間隔 (ミリ秒) */
const HEARTBEAT_MS = 30000;

/**
 * 端末・WebView の状態の変化 (画面の表示・回線・向き・電池・メモリ・長い処理・CSP 違反) を記録する。
 * 不具合の調査で「その時、端末側で何が起きていたか」を後から追えるようにするためのもの。
 * 値は状態の名前と数値だけで、利用者のデータ・認証値は含めない。
 * @param sink: LogSink 記録先
 */
export function installEnvironmentCollectors(sink: LogSink): void {
    const lastAt = new Map<string, number>();
    const throttled = (key: string): boolean => {
        const now = Date.now();
        const last = lastAt.get(key) ?? 0;
        if (now - last < THROTTLE_MS) return true;
        lastAt.set(key, now);

        return false;
    };

    // 画面の表示状態 (背景・PiP・ロック)。WebView の JS が止まる・再開する境目の把握に使う
    document.addEventListener('visibilitychange', () => sink('info', 'page', `visibility=${document.visibilityState}`));
    window.addEventListener('pageshow', event => sink('info', 'page', `pageshow persisted=${(event as PageTransitionEvent).persisted}`));
    window.addEventListener('pagehide', event => sink('info', 'page', `pagehide persisted=${(event as PageTransitionEvent).persisted}`));
    document.addEventListener('freeze', () => sink('warn', 'page', 'freeze (WebView の JS が凍結された)'));
    document.addEventListener('resume', () => sink('info', 'page', 'resume (凍結から復帰)'));
    window.addEventListener('focus', () => sink('debug', 'page', 'window focus'));
    window.addEventListener('blur', () => sink('debug', 'page', 'window blur'));

    // 回線
    window.addEventListener('online', () => sink('info', 'net', 'online'));
    window.addEventListener('offline', () => sink('warn', 'net', 'offline'));
    const connection = (navigator as Navigator & { connection?: EventTarget & Record<string, unknown> }).connection;
    const describeConnection = (): string =>
        `type=${connection?.type ?? '-'} effective=${connection?.effectiveType ?? '-'} downlink=${connection?.downlink ?? '-'}Mbps rtt=${connection?.rtt ?? '-'}ms saveData=${connection?.saveData ?? '-'}`;
    if (connection !== undefined) {
        sink('info', 'net', `initial ${describeConnection()} online=${navigator.onLine}`);
        connection.addEventListener('change', () => sink('info', 'net', `change ${describeConnection()}`));
    } else {
        sink('info', 'net', `initial online=${navigator.onLine}`);
    }

    // 向き・大きさ・全画面
    const describeScreen = (): string =>
        `inner=${window.innerWidth}x${window.innerHeight} dpr=${window.devicePixelRatio} orientation=${screen.orientation?.type ?? '-'} fullscreen=${document.fullscreenElement !== null}`;
    sink('info', 'screen', `initial ${describeScreen()}`);
    let resizeTimer: ReturnType<typeof setTimeout> | null = null;
    window.addEventListener('resize', () => {
        if (resizeTimer !== null) clearTimeout(resizeTimer);
        resizeTimer = setTimeout(() => sink('debug', 'screen', `resize ${describeScreen()}`), 400);
    });
    screen.orientation?.addEventListener('change', () => sink('info', 'screen', `orientation ${describeScreen()}`));
    document.addEventListener('fullscreenchange', () => sink('info', 'screen', `fullscreenchange ${describeScreen()}`));

    // 電池 (対応している WebView のみ)
    const nav = navigator as Navigator & { getBattery?: () => Promise<EventTarget & { level: number; charging: boolean }> };
    if (typeof nav.getBattery === 'function') {
        nav.getBattery()
            .then(battery => {
                const describe = (): string => `level=${Math.round(battery.level * 100)}% charging=${battery.charging}`;
                sink('info', 'battery', `initial ${describe()}`);
                battery.addEventListener('chargingchange', () => sink('info', 'battery', `chargingchange ${describe()}`));
                battery.addEventListener('levelchange', () => {
                    if (!throttled('battery-level')) sink('debug', 'battery', `levelchange ${describe()}`);
                });
            })
            .catch(() => undefined);
    }

    // 長い処理 (JS が止まって映像・操作が固まる原因の把握)
    try {
        const observer = new PerformanceObserver(list => {
            for (const entry of list.getEntries()) {
                if (entry.duration >= LONG_TASK_MIN_MS && !throttled('longtask'))
                    sink('warn', 'perf', `longtask ${Math.round(entry.duration)}ms at ${Math.round(entry.startTime)}ms`);
            }
        });
        observer.observe({ entryTypes: ['longtask'] });
    } catch {
        // longtask に対応していない WebView
    }

    // 読み込みの失敗 (画像・スクリプト・CSS) と CSP 違反
    window.addEventListener(
        'error',
        event => {
            const target = event.target as (EventTarget & { src?: string; href?: string; tagName?: string }) | null;
            if (target !== null && target !== (window as unknown as EventTarget) && typeof target.tagName === 'string') {
                const url = target.src ?? target.href ?? '';
                if (!throttled(`resource-${url}`)) sink('warn', 'resource', `${target.tagName.toLowerCase()} load failed: ${redactLogText(url.split('?')[0])}`);
            }
        },
        true,
    );
    document.addEventListener('securitypolicyviolation', event =>
        sink('warn', 'resource', `CSP violation ${event.violatedDirective} ${redactLogText(event.blockedURI.split('?')[0])}`),
    );

    // 定期の見張り (メモリ・タイマーの遅れ)。タイマーの遅れは、JS が止まっていた時間の目安になる
    let expected = Date.now() + HEARTBEAT_MS;
    setInterval(() => {
        const now = Date.now();
        const drift = now - expected;
        expected = now + HEARTBEAT_MS;
        const memory = (performance as Performance & { memory?: { usedJSHeapSize: number; jsHeapSizeLimit: number } }).memory;
        const heap = memory === undefined ? '' : ` heap=${Math.round(memory.usedJSHeapSize / 1048576)}/${Math.round(memory.jsHeapSizeLimit / 1048576)}MB`;
        if (drift > 2000) sink('warn', 'perf', `timer drift +${drift}ms (JS が一時停止していた可能性)${heap}`);
        else sink('debug', 'perf', `heartbeat visibility=${document.visibilityState}${heap}`);
    }, HEARTBEAT_MS);
}
