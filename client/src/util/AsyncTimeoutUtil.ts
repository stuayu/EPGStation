/**
 * 応答が返らない通信を打ち切るための小さなユーティリティ。
 * ダッシュボードのウィジェットのように、応答が遅いと読み込み中のまま止まる画面で使う。
 * 依存を持たない純粋な TS のみを置く (test/ut/client-async-timeout-util.test.js で検証)。
 */

/** タイムアウトで打ち切ったことを示す例外 (通信失敗と区別するため) */
export class RequestTimeoutError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'RequestTimeoutError';
    }
}

/**
 * Promise に時間制限を付ける。時間内に解決・失敗しなければ RequestTimeoutError で失敗する。
 * 打ち切った後に元の Promise が解決しても結果は捨てる (呼び出し側は再試行できる)。
 * @param promise 対象の Promise
 * @param timeoutMs 制限時間 (ms)
 * @return 元の結果
 */
export function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const timeout = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new RequestTimeoutError(`応答が ${timeoutMs}ms を超えました`)), timeoutMs);
    });
    return Promise.race([promise, timeout]).finally(() => {
        if (timer !== null) clearTimeout(timer);
    });
}

/**
 * 取得失敗の表示文言を決める (タイムアウトは「時間内に応答がない」と分けて伝える)
 * @param error 捕捉した例外
 * @return 利用者へ出す文言
 */
export function resolveFetchErrorMessage(error: unknown, fallback: string): string {
    if (error instanceof RequestTimeoutError) {
        return '時間内に応答がありませんでした。再試行してください';
    }
    return fallback;
}
