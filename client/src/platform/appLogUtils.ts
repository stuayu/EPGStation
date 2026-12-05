/**
 * アプリのログ (ネイティブ側と JS 側) を扱う純粋関数とリングバッファ。
 * Capacitor などのネイティブ依存を持たないので、Node の単体テストから直接読み込める。
 */

/** ログ 1 行。時刻は epoch ミリ秒 */
export interface AppLogEntry {
    time: number;
    /** 出所。native はネイティブ (iOS / Android)、js は WebView の JS */
    source: 'native' | 'js';
    /** 分類 (hls / player / gateway / app / console など) */
    category: string;
    level: 'debug' | 'info' | 'warn' | 'error';
    message: string;
}

/** ログの絞り込み条件 */
export interface AppLogFilter {
    /** 'all' のときは分類で絞らない */
    category: string;
    /** true のとき warn / error だけ */
    onlyProblems: boolean;
    /** 部分一致 (大文字小文字を区別しない)。空なら絞らない */
    text: string;
}

/** 画面に出す最大行数。古い行から捨てる */
export const APP_LOG_CAPACITY = 2000;

/** 本文の最大長。長すぎる行は切り詰める */
export const APP_LOG_MESSAGE_MAX = 1000;

/**
 * 秘密になりうる値を伏せる。Cookie・Authorization・ゲートウェイの secret・トークン類。
 * ログ・コピーの両方へ入る前に必ず通す。
 * @param text: string 元の文字列
 * @return string 伏せた文字列
 */
export function redactLogText(text: string): string {
    return text
        .replace(/(epgs_gw=)[^;\s"']+/gi, '$1***')
        .replace(/(authorization|cookie|set-cookie|x-epgs-gateway-secret|cf-access-client-(?:id|secret))(["']?\s*[:=]\s*)[^\r\n]*/gi, '$1$2***')
        .replace(/([?&\s](?:token|secret|password|apikey|api_key|access_token)=)[^&\s"']+/gi, '$1***')
        .replace(/(bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1***');
}

/**
 * 1 行の文字列にする。時刻は端末のローカル時刻 (HH:mm:ss.SSS)。
 * @param entry: AppLogEntry
 * @return string
 */
export function formatLogLine(entry: AppLogEntry): string {
    const d = new Date(entry.time);
    const pad = (value: number, width: number): string => String(value).padStart(width, '0');
    const time = `${pad(d.getHours(), 2)}:${pad(d.getMinutes(), 2)}:${pad(d.getSeconds(), 2)}.${pad(d.getMilliseconds(), 3)}`;
    const level = entry.level === 'error' ? 'E' : entry.level === 'warn' ? 'W' : entry.level === 'debug' ? 'D' : 'I';

    return `${time} ${level} [${entry.source === 'native' ? 'N' : 'J'}:${entry.category}] ${entry.message}`;
}

/**
 * 値を AppLogEntry へ整える。形式が違うものは null (ネイティブの戻り値を信用しない)。
 * @param value: unknown
 * @return AppLogEntry | null
 */
export function normalizeLogEntry(value: unknown, source: 'native' | 'js'): AppLogEntry | null {
    if (typeof value !== 'object' || value === null) return null;
    const record = value as Record<string, unknown>;
    if (typeof record.time !== 'number' || !Number.isFinite(record.time) || typeof record.message !== 'string') return null;
    const level = record.level === 'error' || record.level === 'warn' || record.level === 'debug' ? record.level : 'info';
    const category = typeof record.category === 'string' && record.category !== '' ? record.category : 'app';

    return { time: record.time, source, category, level, message: redactLogText(record.message).slice(0, APP_LOG_MESSAGE_MAX) };
}

/**
 * 複数の出所のログを時刻順に並べる (同時刻は引数の順を保つ)。
 * @param lists: AppLogEntry[][]
 * @return AppLogEntry[] 古い順
 */
export function mergeLogs(...lists: AppLogEntry[][]): AppLogEntry[] {
    return lists
        .flatMap((list, order) => list.map((entry, index) => ({ entry, order, index })))
        .sort((a, b) => a.entry.time - b.entry.time || a.order - b.order || a.index - b.index)
        .map(item => item.entry);
}

/**
 * 条件に合う行だけを返す。
 * @param entries: AppLogEntry[]
 * @param filter: AppLogFilter
 * @return AppLogEntry[]
 */
export function filterLogs(entries: AppLogEntry[], filter: AppLogFilter): AppLogEntry[] {
    const needle = filter.text.trim().toLowerCase();

    return entries.filter(entry => {
        if (filter.category !== 'all' && entry.category !== filter.category) return false;
        if (filter.onlyProblems && entry.level !== 'warn' && entry.level !== 'error') return false;

        return needle === '' || formatLogLine(entry).toLowerCase().includes(needle);
    });
}

/**
 * 出現する分類の一覧 (出現数の多い順)。
 * @param entries: AppLogEntry[]
 * @return string[]
 */
export function listLogCategories(entries: AppLogEntry[]): string[] {
    const counts = new Map<string, number>();
    for (const entry of entries) counts.set(entry.category, (counts.get(entry.category) ?? 0) + 1);

    return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([category]) => category);
}

/**
 * コピー用の本文。先頭に端末・アプリの情報 (header の各行) を付ける。
 * @param entries: AppLogEntry[]
 * @param header: string[] 先頭に付ける行 (バージョン・OS など。秘密を含めない)
 * @param now: number 作成時刻 (epoch ミリ秒)
 * @return string
 */
export function buildLogCopyText(entries: AppLogEntry[], header: string[], now: number): string {
    const lines = [
        'EPGStation アプリログ',
        `作成: ${new Date(now).toISOString()}`,
        ...header.map(line => redactLogText(line)),
        `行数: ${entries.length}`,
        '',
        ...entries.map(formatLogLine),
    ];

    return lines.join('\n');
}

/** JS 側のログを持つリングバッファ。容量を超えたら古い行から捨てる */
export class AppLogBuffer {
    private entries: AppLogEntry[] = [];

    public constructor(private readonly capacity: number = APP_LOG_CAPACITY) {}

    /**
     * 1 行足す。本文は秘密を伏せ、長すぎれば切り詰める。
     * @param level: AppLogEntry['level']
     * @param category: string
     * @param message: string
     * @param time: number 時刻 (省略時は現在)
     */
    public add(level: AppLogEntry['level'], category: string, message: string, time: number = Date.now()): void {
        this.entries.push({ time, source: 'js', category, level, message: redactLogText(message).slice(0, APP_LOG_MESSAGE_MAX) });
        if (this.entries.length > this.capacity) this.entries.splice(0, this.entries.length - this.capacity);
    }

    /** @return AppLogEntry[] 古い順の写し */
    public snapshot(): AppLogEntry[] {
        return this.entries.slice();
    }

    public clear(): void {
        this.entries = [];
    }
}

/**
 * console の引数を 1 本の文字列にする。Error は message と先頭の stack を使う。
 * @param args: unknown[]
 * @return string
 */
export function stringifyConsoleArgs(args: unknown[]): string {
    return args
        .map(arg => {
            if (typeof arg === 'string') return arg;
            if (arg instanceof Error) return `${arg.name}: ${arg.message}${arg.stack ? ` | ${arg.stack.split('\n').slice(0, 3).join(' / ')}` : ''}`;
            try {
                return JSON.stringify(arg) ?? String(arg);
            } catch {
                return String(arg);
            }
        })
        .join(' ');
}
