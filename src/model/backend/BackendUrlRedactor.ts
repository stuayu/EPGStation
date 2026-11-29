/**
 * バックエンドの接続先や直近エラーを外へ出す前に、認証情報を伏せる。
 * 利用者の画面・API 応答・ログへ URL の資格情報やトークンを出さないために使う。
 */
export default class BackendUrlRedactor {
    private static readonly SECRET_QUERY_KEYS =
        /^(token|access_token|refresh_token|password|secret|api[_-]?key|key|authorization)$/i;

    /**
     * 接続先文字列を表示用に伏せる。named pipe / unix socket は資格情報を持たないためそのまま返す。
     * URL の user:password@ は *** へ置き換え、秘匿らしいクエリの値も伏せる
     * @param url: string 接続先文字列
     * @return string 表示用の接続先
     */
    public static redactUrl(url: string): string {
        if (/\\\\.\\pipe/.test(url) || /(?:\/|\+)unix:/.test(url)) return url;

        try {
            const parsed = new URL(url);
            if (parsed.username !== '' || parsed.password !== '') {
                parsed.username = '***';
                parsed.password = '';
            }
            for (const key of [...parsed.searchParams.keys()]) {
                if (BackendUrlRedactor.SECRET_QUERY_KEYS.test(key)) parsed.searchParams.set(key, '***');
            }

            return parsed.toString();
        } catch {
            return '[invalid url]';
        }
    }

    /**
     * エラーメッセージなど自由文から、URL の資格情報と秘匿らしいクエリの値を伏せる
     * @param text: string
     * @return string
     */
    public static redactText(text: string): string {
        return text
            .replace(/\b([a-z][a-z\d+.-]*:\/\/)[^\s/@]+@/gi, '$1***@')
            .replace(
                /\b(token|access_token|refresh_token|password|secret|api[_-]?key|authorization)=([^\s&;]+)/gi,
                '$1=***',
            );
    }
}
